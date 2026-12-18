// 2026-11-12 AI 상담 도우미 1단계(관리자 시험용) — 손님 한 명의 상담 기록을 Claude가 정리
// 누가: CRM 관리자 계정만 (상담사 계정은 거절). 결과는 화면에만 보여 주고 저장하지 않는다.
// Claude에게 보내는 것: 체크 답(check_extra)·점수 단계·혈압약 여부·체험/구매 단계·이번 콜 칸·지난 콜 기록
// 보내지 않는 것: 이름·전화·주소·메모(글 보관함)·문자 기록·편지 읽은 기록
// 필요한 비밀값(Supabase Edge Function Secrets): ANTHROPIC_API_KEY  (SUPABASE_URL·SUPABASE_SERVICE_ROLE_KEY는 기본 제공)
import Anthropic from "npm:@anthropic-ai/sdk@1.3.0";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
// 2026-11-12: 서버 키(예전 service_role)는 이 프로젝트에서 안 먹음 → 로그인한 사람 본인 권한(apikey+JWT)으로 읽음. CRM 화면과 같은 권한
const ALLOW = ["https://newhealth.kr", "http://127.0.0.1:8766", "http://localhost:8766"];
const MODEL = "claude-opus-5-5";

function cors(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && ALLOW.includes(origin) ? origin : ALLOW[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };
}
const reply = (o: unknown, status: number, origin: string | null) =>
  new Response(JSON.stringify(o), { status, headers: cors(origin) });

// CRM·체크 페이지와 같은 규칙: 보이는 점수 = 100 − 원점수(최소 5), 90↑양호 · 60~89주의 · 43~59경계 · 42↓심각 (2026-12-10, 옛 64/33)
function stage(raw: unknown) {
  if (raw === null || raw === undefined || raw === "") return null;
  const v = Math.max(5, Math.min(100, 100 - Math.round(Number(raw))));
  return `${v}점(${v >= 90 ? "양호" : v >= 60 ? "주의" : v >= 43 ? "경계" : "심각"})`;
}
const t = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

function buyStage(c: any) {
  if (c.purchase_status === "카드결제" || c.purchase_status === "현금입금" || c.purchase_confirmed_at) return "본품 구매 확정";
  if (t(c.purchase_status) === "구매신청" || t(c.purchase_product)) return "본품 구매신청·입금 전";
  if (c.trial_paid === true || c.trial_status === "카드결제완료" || c.trial_status === "현금입금완료") return "체험 결제 완료(체험 중)";
  if (t(c.trial_status)) return "체험 신청·입금 전";
  if (c.check_status === "완료") return "혈관체크 완료·체험 미신청";
  return "혈관체크 전";
}

// 손님 기록을 글로 묶음 — 항목마다 이름표를 달아 AI가 근거를 그 이름으로 적게 한다
function buildRecord(c: any, logs: any[]) {
  const out: string[] = [];
  out.push(`[손님 기본] 단계: ${buyStage(c)} / 혈류 점수: ${stage(c.blood_flow_score) ?? "없음"} / 혈관 점수: ${stage(c.vessel_score) ?? "없음"} / 혈압약(체크 답): ${t(c.bp_med) || "모름"}`);
  let ex = c.check_extra;
  if (typeof ex === "string") { try { ex = JSON.parse(ex); } catch { ex = null; } }
  const names: Record<string, string> = { status: "혈압에 대해 들은 말", med: "혈압약", family: "가족력", wish: "바라는 것", experience: "해 본 방법", concern: "다른 방법 찾는 이유", conditions: "진료·검진에서 들은 것" };
  if (ex && typeof ex === "object") {
    const lines = Object.entries(names).map(([k, n]) => {
      const v = (ex as any)[k]; const a = Array.isArray(v) ? v : v ? [v] : [];
      return a.length ? `- ${n}: ${a.join(", ")}` : "";
    }).filter(Boolean);
    if (lines.length) out.push(`[체크 답 — 손님이 직접 고름]\n${lines.join("\n")}`);
  }
  // 2026-11-12: CRM '혈관체크 결과' 칸의 증상(A)·위험요인(B) 답 — 첫 실제 시험에서 빠져 있던 것
  const A_NAME = ["손발 차가움", "손발 저림", "다리 쥐", "다리 부종", "목·어깨 뻣뻣", "오후 멍함", "숨참·피로", "단어 막힘"];
  const B_NAME = ["50세 이상", "혈압 진단받음", "고지혈 진단받음", "혈당 진단받음", "흡연", "운동 부족", "짜고 기름진 식사", "수면 부족·스트레스", "가족력(혈압·심장·뇌혈관)"];
  const ans = (o: any, p: string, i: number) => { if (typeof o === "string") { try { o = JSON.parse(o); } catch { o = null; } }
    if (!o) return ""; return t(Array.isArray(o) ? o[i] : (o[p + (i + 1)] ?? o[p.toLowerCase() + (i + 1)])); };
  const sym = A_NAME.map((n, i) => [n, ans(c.answers_a, "A", i)]).filter(([, v]) => v === "자주" || v === "가끔").map(([n, v]) => `${n}(${v})`);
  const risk = B_NAME.filter((_, i) => ans(c.answers_b, "B", i) === "예");
  if (sym.length || risk.length) out.push(`[체크 증상·위험요인 — 손님이 직접 고름]${sym.length ? `\n- 증상: ${sym.join(", ")}` : ""}${risk.length ? `\n- 위험요인: ${risk.join(", ")}` : ""}`);
  const old: [string, string][] = [["customer_trait", "고객특성"], ["medical_history", "병력"], ["bp_reading", "혈압 수치"], ["htn_duration", "고혈압 기간"], ["med_taking", "약 복용"], ["worry_point", "걱정"], ["expectation_point", "기대"], ["discomfort_point", "불편"], ["prior_experience", "이전 경험"], ["other_trait", "특이사항"]];
  const oldLines = old.filter(([f]) => t(c[f])).map(([f, n]) => `- ${n}: ${t(c[f])}`);
  if (oldLines.length) out.push(`[상담사가 나눠 적은 칸]\n${oldLines.join("\n")}`);
  for (const l of logs) {
    const s = l.snapshot || {};
    const parts = [
      t(l.consult_type) && `상담목적: ${t(l.consult_type)}`,
      t(l.consult_result) && `결과: ${t(l.consult_result)}`,
      (t(l.result_reason) || t(l.result_reason_other)) && `결과이유: ${[t(l.result_reason), t(l.result_reason_other)].filter(Boolean).join(", ")}`,
      t(l.call_summary) && `상담 내용: ${t(l.call_summary)}`,
      t(l.customer_quote) && `손님 한마디: "${t(l.customer_quote)}"`,
      t(l.product_response) && `제품 반응: ${t(l.product_response)}`,
      (t(l.next_call_date) || t(s.next_call_purpose)) && `다음 콜 예정: ${[t(l.next_call_date), t(l.next_call_time), t(s.next_call_purpose)].filter(Boolean).join(" ")}`,
    ].filter(Boolean);
    out.push(`[${l.call_count ?? "?"}차 콜${l.call_date ? ` · ${l.call_date}` : ""}]\n${parts.length ? parts.join("\n") : "(적힌 내용 없음)"}`);
  }
  const now = [
    t(c.consult_type) && `상담목적: ${t(c.consult_type)}`,
    t(c.consult_result) && `결과: ${t(c.consult_result)}`,
    t(c.call_summary) && `상담 내용: ${t(c.call_summary)}`,
    t(c.customer_quote) && `손님 한마디: "${t(c.customer_quote)}"`,
  ].filter(Boolean);
  if (now.length) out.push(`[이번 콜(${c.call_count ?? 1}차, 아직 저장 전)]\n${now.join("\n")}`);
  return out.join("\n\n");
}

const SYSTEM = `당신은 엔오건강 상담사를 돕는 기록 정리 도우미입니다. 손님은 혈압을 걱정하는 60대 이상 시니어입니다.
받은 상담 기록만 보고 다음 통화를 준비할 수 있게 정리합니다.

지킬 것
- 기록에 있는 사실만 씁니다. 기록에 없는 걱정·사정·감정을 짐작해 만들지 않습니다. 근거가 없으면 그 항목을 비워 둡니다.
- 항목마다 근거를 기록의 이름표 그대로 적습니다(예: "2차 콜 · 2026-11-08", "체크 답 — 손님이 직접 고름").
- 진단, 약을 줄이거나 끊으라는 말, 효능 단정은 쓰지 않습니다. 혈압약은 깎아내리지 않습니다.
- 손님을 존중하는 말로 씁니다. 훈계·핀잔처럼 들리는 표현, "고집", "의심 많음" 같은 낙인은 쓰지 않습니다.
- "숫자" 대신 "혈압 수치"라고 씁니다.
- 요약은 2~3문장, 쉬운 한국어로 씁니다.
- 다음 통화에서 확인할 것은 최대 3개, 상담사가 그대로 물어볼 수 있는 짧은 문장으로 씁니다. 체크 증상 답이 있으면 그 증상을 구체적으로 묻는 것을 먼저 넣습니다(예: "요즘도 자다가 다리에 쥐가 나시는지"). 문장 끝을 매번 같은 말("여쭤봐도 될까요?")로 반복하지 말고 통화하듯 자연스럽게 씁니다. 이미 설명한 내용을 반복하지 않도록 돕는 항목이 있으면 넣습니다.
- 기록이 거의 없으면 요약에 그 사실을 그대로 쓰고, 확인할 것은 첫 통화에서 들을 것 위주로 씁니다.`;

const SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string", description: "상담 요약 2~3문장" },
    obstacles: {
      type: "array",
      description: "구매·체험을 망설이게 하는 걸림돌(가격·가족·의심·시간·건강 사정 등). 기록에 근거가 있는 것만",
      items: { type: "object", properties: { label: { type: "string" }, evidence: { type: "string" } }, required: ["label", "evidence"], additionalProperties: false },
    },
    next_checks: {
      type: "array",
      description: "다음 통화에서 확인할 것, 최대 3개",
      items: { type: "object", properties: { item: { type: "string" }, evidence: { type: "string" } }, required: ["item", "evidence"], additionalProperties: false },
    },
    record_thin: { type: "boolean", description: "기록이 너무 적어 정리가 어려우면 true" },
  },
  required: ["summary", "obstacles", "next_checks", "record_thin"],
  additionalProperties: false,
};

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return reply({ error: "POST만 받습니다" }, 405, origin);
  try {
    // 1) 로그인한 사람이 관리자인지
    const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const apikey = req.headers.get("apikey") || "";
    const H = { apikey, Authorization: `Bearer ${jwt}` };
    const ur = await fetch(`${SB_URL}/auth/v1/user`, { headers: H });
    const user = ur.ok ? await ur.json() : null;
    if (!user?.id) return reply({ error: "로그인이 필요합니다" }, 401, origin);
    const ar = await fetch(`${SB_URL}/rest/v1/app_users?user_id=eq.${encodeURIComponent(user.id)}&select=role`, { headers: H });
    if (!ar.ok) return reply({ error: `권한 확인 실패(${ar.status})` }, 500, origin);
    const role = (await ar.json())?.[0]?.role;
    if (role !== "admin") return reply({ error: "관리자 시험 기능입니다" }, 403, origin);

    // 2) 손님·지난 콜 기록 읽기
    const { customer_id } = await req.json();
    if (!customer_id) return reply({ error: "손님 id가 없습니다" }, 400, origin);
    const cols = "id,is_test,check_status,blood_flow_score,vessel_score,bp_med,check_extra,answers_a,answers_b,trial_status,trial_paid,purchase_status,purchase_product,purchase_confirmed_at," +
      "customer_trait,medical_history,bp_reading,htn_duration,med_taking,worry_point,expectation_point,discomfort_point,prior_experience,other_trait," +
      "call_count,consult_type,consult_result,call_summary,customer_quote";
    const cr = await fetch(`${SB_URL}/rest/v1/customers?id=eq.${encodeURIComponent(customer_id)}&select=${cols}`, { headers: H });
    if (!cr.ok) return reply({ error: `손님 기록 읽기 실패(${cr.status})` }, 500, origin);
    const c = (await cr.json())?.[0];
    if (!c) return reply({ error: "손님을 찾지 못했습니다" }, 404, origin);
    // 2026-11-12: call_logs 표는 직접 읽기가 잠겨 있음(0건으로 나옴) → CRM 화면과 같은 통로 get_call_logs(관리자 전부·TM 자기 손님)
    const lr = await fetch(`${SB_URL}/rest/v1/rpc/get_call_logs`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ p_customer_id: customer_id }) });
    if (!lr.ok) return reply({ error: `지난 콜 읽기 실패(${lr.status})` }, 500, origin);
    const rawLogs = await lr.json();
    // 이름·전화 등은 버리고 정리에 쓰는 칸만 남김
    const logs = (Array.isArray(rawLogs) ? rawLogs : []).map((l: any) => ({
      call_count: l.call_count, call_date: l.call_date, consult_type: l.consult_type, consult_result: l.consult_result,
      result_reason: l.result_reason, result_reason_other: l.result_reason_other, call_summary: l.call_summary,
      customer_quote: l.customer_quote, product_response: l.product_response,
      next_call_date: l.next_call_date, next_call_time: l.next_call_time,
      snapshot: { next_call_purpose: l.next_call_purpose || l.snapshot?.next_call_purpose || "" },
    }));
    const record = buildRecord(c, logs);

    // 3) Claude에게 정리 요청 (구조화된 답, 안전 거절 시 기본 대체 모델로 다시 시도)
    const client = new Anthropic();
    const res: any = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: `아래는 한 손님의 상담 기록입니다.\n\n${record}` }],
    } as any);
    if (res.stop_reason === "refusal") return reply({ error: "AI가 이 기록을 정리하지 못했습니다" }, 502, origin);
    const text = (res.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    let brief;
    try { brief = JSON.parse(text); } catch { return reply({ error: "AI 답을 읽지 못했습니다" }, 502, origin); }
    return reply({ ok: true, brief, sent_record: record, calls: logs.length, model: res.model, usage: res.usage }, 200, origin);
  } catch (e) {
    // 2026-11-12: 오류 글에 API 키가 찍혀 나온 일 → 키·토큰처럼 보이는 것은 가리고, 키 형식 오류는 따로 안내
    const raw = String((e as Error)?.message || e);
    const status = (e as any)?.status;
    if (/Invalid header value|x-api-key|api[_ -]?key/i.test(raw) || status === 401)
      return reply({ error: `AI 키 설정 오류${status ? `(${status})` : ""}: Supabase Secrets의 ANTHROPIC_API_KEY 값을 확인해 주세요` }, 500, origin);
    const safe = raw.replace(/sk-ant-[A-Za-z0-9_\-]+/g, "sk-ant-****").replace(/Bearer\s+\S+/gi, "Bearer ****");
    return reply({ error: `처리 중 오류${status ? `(${status})` : ""}: ` + safe.slice(0, 160) }, 500, origin);
  }
});
