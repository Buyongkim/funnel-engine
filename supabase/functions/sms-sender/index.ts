// funnel-engine 문자 발송기 (2026-12-09)
// sms_outbox 의 'pending' 문자를 enohealth.co.kr 워드프레스 문자 중계(/wp-json/funnel/v1/sms, 퍼널AI 전용 중계)로 보낸다.
//   - 알리고는 등록 IP(워드프레스 서버)에서만 받으므로 같은 서버를 거치되, 팀(윤정) 중계와는 다른 창구·다른 알리고 계정(퍼널AI)을 쓴다.
//   - 제품 설정 products.settings.sms_live 가 true 인 제품의 문자만 잡는다(기본 false = 아무것도 안 보냄).
//   - 밤 9시 ~ 아침 8시에는 보내지 않는다.
//   - 안 나간 것이 확실한 실패(중계 거절 403·500, 카페24→알리고 cURL 6·7)만 1분 뒤 다시(최대 60번).
//     답을 못 받은 경우·알리고가 거절한 경우는 다시 보내지 않는다(두 번 받기 방지).
// 실행: pg_cron → net.http_post, 헤더 x-cron-key = fe_settings.cron_key
// 비밀값(Edge Function Secrets): RELAY_TOKEN (워드프레스 [설정 → 퍼널AI 문자]의 중계 비밀번호. 팀 엔오 문자와 다른 값)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SITE = "https://enohealth.co.kr";
const NOT_SENT = /cURL error (6|7):|Could not resolve host|Failed to connect to/i;   // 팀 ad-sender와 같은 기준
type Row = Record<string, any>;

function hourKST(): number {
  return Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: "Asia/Seoul" }).format(new Date())) % 24;
}
const bytes = (s: string) => new TextEncoder().encode(s).length;
function titleOf(body: string): string {
  // 첫 줄이 (광고)… 이면 둘째 줄을 제목으로. 44바이트 넘으면 자름
  const lines = body.split("\n").map((s) => s.trim()).filter(Boolean);
  let t = (lines[0] || "").startsWith("(광고)") ? (lines[1] || "") : (lines[0] || "");
  while (bytes(t) > 44) t = t.slice(0, -1);
  return t;
}

async function relay(payload: Row): Promise<{ status: number; body: Row | null; err: string }> {
  try {
    const r = await fetch(`${SITE}/wp-json/funnel/v1/sms`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: Deno.env.get("RELAY_TOKEN") || "", ...payload }),
    });
    return { status: r.status, body: await r.json().catch(() => null), err: "" };
  } catch (e) { return { status: 0, body: null, err: String(e) }; }
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: st } = await sb.from("fe_settings").select("cron_key").eq("id", 1).single();
  if (!st || (req.headers.get("x-cron-key") || "") !== st.cron_key) return new Response("forbidden", { status: 403 });

  if (!Deno.env.get("RELAY_TOKEN")) return new Response("no relay token");
  // 연결 확인만 (문자 안 보냄): ?ping=1 → 중계가 퍼널AI 알리고 잔여 건수를 물어봄
  if (new URL(req.url).searchParams.get("ping") === "1") {
    const p = await relay({ ping: 1 });
    const a = (p.body && p.body.aligo) || {};
    return new Response(JSON.stringify({ status: p.status, ok: p.body?.ok ?? false, error: p.body?.error || p.err || "",
      test: p.body?.test, sms: a.SMS_CNT, lms: a.LMS_CNT, code: a.result_code, msg: a.message }), { headers: { "Content-Type": "application/json" } });
  }

  const h = hourKST();
  if (h < 8 || h >= 21) return new Response("quiet hours");

  const { data: rows, error } = await sb.rpc("fe_claim_outbox", { p_limit: 30 });
  if (error) return new Response("error: " + error.message, { status: 500 });
  if (!rows || !rows.length) return new Response("nothing");

  const { data: prods } = await sb.from("products").select("id,settings");
  const { data: leads } = await sb.from("leads").select("id,product_id").in("id", rows.map((r: Row) => r.lead_id));
  const prodOf = new Map((leads || []).map((l: Row) => [l.id, l.product_id]));
  const setOf = new Map((prods || []).map((p: Row) => [p.id, p.settings || {}]));

  const msgs: Row[] = [];
  for (const r of rows as Row[]) {
    const s = setOf.get(prodOf.get(r.lead_id)) || {};
    const sender = String(s.sender_phone || "").replace(/\D/g, "");
    if (!sender || /[{}]/.test(r.body) || (r.is_ad && !/^\(광고\)/.test(r.body))) {
      await sb.rpc("fe_mark_outbox", { p_id: r.id, p_ok: false, p_result: "점검 실패(발신번호·빈칸·광고 표기)", p_retry: false });
      continue;
    }
    msgs.push({ id: r.id, to: r.to_phone, text: r.body, title: titleOf(r.body), sender });
  }
  if (!msgs.length) return new Response("checked 0");

  const res = await relay({ messages: msgs.map(({ to, text, title, sender }) => ({ to, text, title, sender })) });
  let sent = 0;
  if (!res.body || res.body.ok !== true) {
    // 중계가 받지 않음(403·500) → 안 나간 것이 확실하니 다시. 답을 못 받음(시간 초과 등) → 일부가 갔을 수 있어 다시 보내지 않음(두 번 받기 방지)
    const refused = res.status === 403 || res.status === 500;
    for (const m of msgs) await sb.rpc("fe_mark_outbox", { p_id: m.id, p_ok: false, p_result: "중계: " + (res.err || JSON.stringify(res.body || res.status)), p_retry: refused });
  } else {
    const digits = (x: unknown) => String(x).replace(/\D/g, "");
    const failed = new Set<string>(((res.body.failed || []) as unknown[]).map(digits));
    const errs = ((res.body.errors || []) as unknown[]).map(String);
    const notSent = errs.length > 0 && errs.every((e) => NOT_SENT.test(e));   // 카페24 → 알리고에 닿지 못함 = 안 나감 확실
    for (const m of msgs) {
      const ok = !failed.has(digits(m.to));
      await sb.rpc("fe_mark_outbox", { p_id: m.id, p_ok: ok, p_result: ok ? "ok" : errs.join(" / ").slice(0, 400), p_retry: !ok && notSent });
      if (ok) sent++;
    }
  }
  return new Response(JSON.stringify({ tried: msgs.length, sent }), { headers: { "Content-Type": "application/json" } });
});
