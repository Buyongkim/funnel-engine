// 새 고객이 customers 테이블에 저장되면(INSERT) 텔레그램 알림방으로 알림을 보낸다.
// 개인정보 보호: 이름은 가운데를 가리고(김*만), 전화번호는 끝 4자리만 보낸다. (텔레그램은 해외 서비스)
// 필요한 비밀값(Supabase Edge Function Secrets): TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
const TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN");
const CHAT_ID = Deno.env.get("TELEGRAM_CHAT_ID");
// 2026-11-01: 로터스 개인 대화방(편지 읽기 주간 보고 전용). 상담사 알림방(CHAT_ID)으로는 절대 보내지 않는다.
const OWNER_CHAT_ID = Deno.env.get("TELEGRAM_OWNER_CHAT_ID");

// CRM·결과 화면과 같은 규칙: 보이는 점수 = 100 − 원점수 (최소 5점)
function vis(v) {
  if (v === null || v === undefined || v === "") return null;
  return Math.max(5, Math.min(100, 100 - Math.round(Number(v))));
}

// 신청 직후에는 담당 TM·점수가 아직 비어 있을 수 있어, 잠시 뒤 DB에서 최신 값을 다시 읽는다
const SB_URL = Deno.env.get("SUPABASE_URL");
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const WAIT_MS = 8000;
async function latest(r) {
  if (!SB_URL || !SB_KEY || r.id == null) return r;
  try {
    const res = await fetch(`${SB_URL}/rest/v1/customers?id=eq.${encodeURIComponent(r.id)}&select=*`, {
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
    });
    const rows = await res.json();
    return Array.isArray(rows) && rows[0] ? rows[0] : r;
  } catch (_) { return r; }
}

// 이름 가리기: 김종만 → 김*만, 김철 → 김*, 남궁민수 → 남**수
function maskName(n) {
  const s = String(n || "").trim();
  if (!s) return "";
  if (s.length <= 2) return s[0] + "*";
  return s[0] + "*".repeat(s.length - 2) + s[s.length - 1];
}
function last4(p) {
  const d = String(p || "").replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : "";
}

// 2026-12-07 로터스 "유입경로를 명단으로 하지 말고 몸세·맥압·혈관체크로 구분" — CRM 화면(srcLabel)과 같은 규칙으로 알림에도.
// 들어온 페이지(check_page)로 이름을 붙임. 문자 링크 손님은 check_page가 늘 'bloodcheck'라, 몸세를 시작한 흔적(hm_partial·hyeolmaek)이 있으면 몸세.
// 페이지가 없는 손님(소개·TM직접등록·옛 nocust_…)은 예전 source 그대로. DB source는 바꾸지 않음.
const SRC_PAGE = { "hyeolmaek-2027": "몸세", "maekap": "맥압", "bloodcheck": "혈관체크" };
function srcLabel(r) {
  const pg = String((r && r.check_page) || ""), ex = (r && r.check_extra) || {};
  if (pg === "bloodcheck" && (ex.hm_partial || ex.hyeolmaek)) return r.check_status === "완료" ? "몸세·혈관체크" : "몸세";
  return SRC_PAGE[pg] || String((r && r.source) || "");
}

// 2026-10-29: 체험 페이지를 처음 열고 아직 신청 안 한 손님 = 가장 뜨거운 손님 → TM이 먼저 전화
// 체험 페이지 열람 시각(trial_checked_at)은 시트가 5분마다 복사해 오므로, 알림은 열람 뒤 최대 약 5분 안에 간다
function trialApplied(r) {
  return !!(r.trial_applied_at || (r.trial_status && String(r.trial_status).trim()) || r.trial_paid === true ||
    r.purchase_product || r.purchase_status);
}
function isFreshTrialView(r) {
  if (!r.trial_checked_at || trialApplied(r) || r.is_test === true) return false;
  const t = Date.parse(r.trial_checked_at);
  return !isNaN(t) && Date.now() - t < 60 * 60000;   // 한 시간 넘은 열람(밀린 복사)은 알리지 않음
}

async function notify(r, isRecheckUpdate, isTrialView = false) {
  // 알림 시각 = 지금 (created_at은 저장 형식에 따라 9시간 어긋날 수 있어 쓰지 않음)
  const when = new Date().toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  // 재체크면 이번 회차 점수(recheck2~6_…)를, 아니면 1차 점수를 보여준다
  const rc = Number(r.recheck_count || 0), nth = rc + 1;
  const useRe = rc > 0 && r["recheck" + nth + "_blood_flow_score"] != null;
  const a = vis(useRe ? r["recheck" + nth + "_blood_flow_score"] : r.blood_flow_score);
  const b = vis(useRe ? r["recheck" + nth + "_vessel_score"] : r.vessel_score);
  let scores = a !== null && b !== null ? `혈류 ${a} / 혈관 ${b}` : "";
  if (useRe && scores) {
    const a1 = vis(r.blood_flow_score), b1 = vis(r.vessel_score);
    const d = (x, y) => (x === null || y === null) ? "" : (x - y > 0 ? `+${x - y}` : `${x - y}`);
    if (a1 !== null && b1 !== null) scores += ` (1차 대비 혈류 ${d(a, a1)}, 혈관 ${d(b, b1)})`;
  }
  const check = r.type ? `🩺 ${r.type}${scores ? " · " + scores : ""}` : (scores ? `🩺 ${scores}` : "🩺 체크 전 (연락처만 접수)");

  // 같은 번호로 다시 체크한 기존 고객이면 재체크로 표시 (CRM의 재체크 횟수 칸 기준)
  const recheck = !isTrialView && (isRecheckUpdate || Number(r.recheck_count || 0) > 0);

  if (isTrialView) {
    const opened = new Date(r.trial_checked_at).toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit",
    });
    const tv = [
      "🔥 체험 페이지 열람 (아직 미신청)",
      `🕐 열람: ${opened}`,
      `👤 담당: ${r.tm || "미배정"}`,
      `🙋 고객: ${maskName(r.name) || "-"}${last4(r.phone) ? ` (끝번호 ${last4(r.phone)})` : ""}`,
      `📍 유입: ${srcLabel(r) || "-"}`,
      check,
      "→ 먼저 전화해 주세요",
      "※ '체험 페이지 보셨죠?'는 말하지 말고, 체크 결과 안부로 시작",
      "CRM: https://newhealth.kr/crm/",
    ].join("\n");
    return await send(tv);
  }

  const text = [
    recheck ? `🔁 기존 고객 재체크 (${Number(r.recheck_count) + 1}차)` : "🔔 새 DB 접수",
    `🕐 ${when}`,
    `👤 담당: ${r.tm || "미배정"}`,
    (maskName(r.name) || last4(r.phone)) ? `🙋 고객: ${maskName(r.name) || "-"}${last4(r.phone) ? ` (끝번호 ${last4(r.phone)})` : ""}` : "🙋 고객: -",
    `📍 유입: ${srcLabel(r) || "-"}`,
    check,
    // 2026-12-10 로터스 "빼 주세요": 새 DB 알림의 "→ 10분 안에 전화해 주세요" 줄 뺌(재체크 안내 줄은 그대로)
    recheck ? "→ 지난 결과와 비교해서 안내해 주세요" : "",
    "CRM: https://newhealth.kr/crm/",
  ].filter(Boolean).join("\n");

  return await send(text);
}

// 2026-10-30: 체험 신청 · 구매 신청(입금 대기) · 입금 기한 지남
const TRIAL_APPLY_WORDS = ["체험신청", "온라인", "전화"];
function nowKst() {
  return new Date().toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}
function whoLine(name, phone) {
  return `🙋 고객: ${maskName(name) || "-"}${last4(phone) ? ` (끝번호 ${last4(phone)})` : ""}`;
}
function won(n) {
  const v = Number(String(n ?? "").replace(/[^0-9]/g, ""));
  return v ? v.toLocaleString("ko-KR") + "원" : "";
}
function trialApplyText(r) {
  return [
    "💳 체험 신청 (입금 대기)",
    `🕐 ${nowKst()}`,
    `👤 담당: ${r.tm || "미배정"}`,
    whoLine(r.name, r.phone),
    `📍 유입: ${srcLabel(r) || "-"}`,
    "→ 계좌 안내 문자는 자동으로 나갑니다. 3일째 아침까지 입금 없으면 전화 알림이 다시 옵니다",
    "CRM: https://newhealth.kr/crm/",
  ].join("\n");
}
// 2026-11-05: 체험 페이지 [상담 요청하기] — 손님 화면에 '오늘 중으로'(평일 9~18시) / 그 밖엔 '다음 평일 오전 중으로'라고 약속함
function consultWhen() {
  const k = new Date(Date.now() + 9 * 3600000), d = k.getUTCDay(), h = k.getUTCHours();
  if (d >= 1 && d <= 5 && h < 9) return "오늘 오전 중으로";
  if (d >= 1 && d <= 5 && h < 18) return "오늘 중으로";
  let add = 1;
  while (![1, 2, 3, 4, 5].includes((d + add) % 7)) add++;
  if (add === 1) return "내일 오전 중으로";
  return ["일", "월", "화", "수", "목", "금", "토"][(d + add) % 7] + "요일 오전 중으로";
}
function consultText(r) {
  const a = vis(r.blood_flow_score), b = vis(r.vessel_score);
  const scores = a !== null && b !== null ? `혈류 ${a} / 혈관 ${b}` : "";
  // 2026-12-09 로터스 "네, 바꿔 줘": 이름표는 누른 버튼(check_extra.call_from) 기준 — CRM callReasonTxt와 같음
  const ex = (r && r.check_extra) || {}, f = String(ex.call_from || "");
  const dc = f === "trial_dc" || (!f && ex.dc === "1"), tr = f === "cheon_trial";
  const hb = f === "hm_buy";   // 2026-12-15 로터스: /hm-buy/ 상담 예약 = 구매 상담 요청(CRM과 같음)
  const mk = !dc && !tr && !hb && (f === "maekap_result" || ex.call_reason === "maekap");
  return [
    dc ? "📞 체험 할인 상담 요청 (19,000원 · 상담사 전화 기다림)" : tr ? "📞 체험 상담 요청 (체험 페이지 · 상담사 전화 기다림)"
      : hb ? "📞 구매 상담 요청 (구매 안내 · 상담사 전화 기다림)"
      : mk ? "📞 맥압 확인 상담 요청 (맥압 랜딩 · 상담사 전화 기다림)" : "📞 상담 요청 (상담사 전화 기다림)",
    mk && ex.mk_quiz ? `🧪 퀴즈에서 고른 혈압: ${ex.mk_quiz}` : "",
    ex.call_when && ex.call === "request" ? `🗓 원하는 통화 시간: ${ex.call_when}` : "",
    `🕐 ${nowKst()}`,
    `👤 담당: ${r.tm || "미배정"}`,
    whoLine(r.name, r.phone),
    `📍 유입: ${srcLabel(r) || "-"}`,
    r.type ? `🩺 ${r.type}${scores ? " · " + scores : ""}` : (scores ? `🩺 ${scores}` : ""),
    `→ 손님 화면에 '${consultWhen()} 전화드린다'고 안내됐습니다. 꼭 전화해 주세요`,
    "CRM: https://newhealth.kr/crm/",
  ].filter(Boolean).join("\n");
}
function purchaseText(q, c) {
  const what = [q.product, won(q.amount), q.pay_method].filter(Boolean).join(" · ");
  return [
    q.source === "crm" ? "🛒 구매 신청 (상담사 접수 · 입금 대기)" : "🛒 구매 신청 (웹 · 입금 대기)",
    `🕐 ${nowKst()}`,
    `👤 담당: ${q.tm || c.tm || "미배정"}`,
    whoLine(q.name || c.name, q.phone || c.phone),
    what ? `📦 ${what}` : "📦 (상품 미입력)",
    q.customer_id ? "" : "⚠️ CRM에서 손님을 못 찾음 — 이름·끝번호로 확인",
    "→ 입금 확인 전입니다. 다음 날 아침까지 입금 없으면 전화 알림이 다시 옵니다",
    "CRM: https://newhealth.kr/crm/",
  ].filter(Boolean).join("\n");
}
function deadlineText(items) {
  const lines = items.map((it) => {
    const r = it.record || {}, q = it.request || {};
    if (it.kind === "purchase") {
      const what = [q.product, won(q.amount)].filter(Boolean).join(" · ");
      return `• 🛒 구매 · ${q.tm || r.tm || "미배정"} · ${maskName(q.name || r.name) || "-"} (끝번호 ${last4(q.phone || r.phone) || "-"})${what ? " · " + what : ""}`;
    }
    return `• 💳 체험 · ${r.tm || "미배정"} · ${maskName(r.name) || "-"} (끝번호 ${last4(r.phone) || "-"})`;
  });
  return [
    `⏰ 입금 기한 지남 — 전화할 차례 ${items.length}명`,
    `🕐 ${nowKst()}`,
    ...lines,
    "→ 체험은 신청 3일째, 구매는 다음 날까지 입금이 없던 분입니다",
    "CRM: https://newhealth.kr/crm/",
  ].join("\n");
}

async function send(text, chatId = CHAT_ID) {
  const res = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  return await res.text();
}

// 2026-11-01: 편지 읽기 주간 보고 — 글은 DB 함수 letter_reading_report()가 만들고(서버 열쇠로만 부를 수 있음),
// 여기서는 받아서 로터스 개인 방으로만 보낸다. 부르는 쪽이 글을 넣을 수 없어 엉뚱한 글이 갈 일이 없다.
async function ownerReadingReport() {
  if (!TOKEN || !OWNER_CHAT_ID) return new Response("missing owner chat", { status: 500 });   // 알림방으로 대신 보내지 않음
  if (String(OWNER_CHAT_ID) === String(CHAT_ID)) return new Response("owner chat = team chat", { status: 500 });
  if (!SB_URL || !SB_KEY) return new Response("missing supabase", { status: 500 });
  const res = await fetch(`${SB_URL}/rest/v1/rpc/letter_reading_report`, {
    method: "POST",
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
    body: "{}",
  });
  if (!res.ok) return new Response("report error " + res.status + " " + await res.text(), { status: 500 });
  const text = await res.json();
  if (!text) return new Response("skip (sent recently)");
  return new Response(await send(String(text), OWNER_CHAT_ID));
}

Deno.serve(async (req) => {
  let p;
  try { p = await req.json(); } catch (_) { return new Response("bad json", { status: 400 }); }
  // 2026-11-01: 매주 월요일 편지 읽기 보고 → 로터스 개인 방만
  if (p && p.type === "OWNER_READING_REPORT") return await ownerReadingReport();
  // 2026-10-30: 매일 10시 입금 기한 지난 손님 목록(telegram_pay_deadlines)
  if (p && p.type === "DEADLINE") {
    if (!TOKEN || !CHAT_ID) return new Response("missing secrets", { status: 500 });
    const items = Array.isArray(p.items) ? p.items : [];
    if (!items.length) return new Response("skip");
    return new Response(await send(deadlineText(items)));
  }
  if (!p || !p.record) return new Response("skip");
  const isPurchaseReq = p.table === "purchase_requests" && p.type === "INSERT";
  // INSERT = 새 고객. UPDATE는 재체크 횟수가 늘어난 경우에만 알림 (메모 수정 등은 무시)
  const isInsert = p.table !== "purchase_requests" && p.type === "INSERT";
  const isRecheckUpdate = p.type === "UPDATE" && p.old_record &&
    Number(p.record.recheck_count || 0) > Number(p.old_record.recheck_count || 0);
  // 2026-10-30: 체험 신청(체험현황이 비어 있다가 채워짐) — 열람보다 먼저 봄(같은 수정에 열람 시각이 함께 들어와도 신청 알림)
  const isTrialApply = p.type === "UPDATE" && p.old_record && !isRecheckUpdate &&
    !String(p.old_record.trial_status || "").trim() && TRIAL_APPLY_WORDS.includes(String(p.record.trial_status || "").trim());
  // 2026-11-05: 상담 요청(비어 있던 상담요청 시각이 채워짐)
  const isConsult = p.type === "UPDATE" && p.old_record && !isRecheckUpdate && !isTrialApply &&
    !p.old_record.consult_requested_at && !!p.record.consult_requested_at;
  // 체험 페이지 첫 열람(비어 있던 열람 시각이 채워짐)
  const isTrialView = p.type === "UPDATE" && p.old_record && !isRecheckUpdate && !isTrialApply && !isConsult &&
    !p.old_record.trial_checked_at && !!p.record.trial_checked_at;
  if (!isPurchaseReq && !isInsert && !isRecheckUpdate && !isTrialApply && !isConsult && !isTrialView) return new Response("skip");
  if (!TOKEN || !CHAT_ID) return new Response("missing secrets", { status: 500 });

  // 바로 응답하고, 알림은 뒤에서(8초 뒤 최신 값으로) 보낸다
  const job = (async () => {
    if (isPurchaseReq) {   // 구매 신청 줄은 이미 다 들어 있음 — 기다리지 않음
      const q = p.record;
      if (q.source === "crm") return;   // 2026-10-30 로터스: 상담사가 직접 접수한 것은 본인이 아니 알림 안 보냄(메인페이지·기한 알림에는 나옴)
      const c = q.customer_id ? await latest({ id: q.customer_id }) : {};
      if (c && c.is_test === true) return;
      await send(purchaseText(q, c || {}));
      return;
    }
    await new Promise((ok) => setTimeout(ok, WAIT_MS));
    const r = await latest(p.record);
    if (isTrialApply) {
      if (r.is_test === true || r.trial_paid === true ||
          ["카드결제완료", "현금입금완료"].includes(String(r.trial_status || "").trim())) return;   // 그 사이 입금됐거나 시험 손님
      await send(trialApplyText(r));
      return;
    }
    if (isConsult) {
      if (r.is_test === true) return;   // 시험 손님은 알림 안 보냄(다른 알림과 같음)
      await send(consultText(r));
      return;
    }
    if (isTrialView && !isFreshTrialView(r)) return;   // 그 사이 신청했거나, 시험 손님이거나, 오래된 열람이면 안 보냄
    await notify(r, isRecheckUpdate, isTrialView);
  })();
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) {
    EdgeRuntime.waitUntil(job);
    return new Response("queued");
  }
  await job;
  return new Response("sent");
});
