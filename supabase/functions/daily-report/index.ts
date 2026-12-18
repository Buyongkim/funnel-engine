// 2026-11-08 아침 8시 자동 보고 프로그램 (계획 docs/자동보고_계획_2026-11-08.md, 표 sql/2026-11-08_daily_report.sql)
// 모든 요청은 비밀 열쇠 k(표 daily_report_key)가 맞아야 함. 'JWT 확인' 끄고 Deploy(링크·예약이 열쇠로만 들어옴).
//   GET  ?k=…[&d=YYYY-MM-DD]            → 보고 페이지(손님 이름 그대로, 로터스만)
//   GET  ?k=…[&d=…]&format=json         → 같은 내용 JSON (Claude 클라우드 분석용)
//   POST {action:'build', k[, day]}     → 표 다시 만들기
//   POST {action:'clarity', k}          → Clarity 데이터 API(최근 24시간, 주소별) 저장 — 하루 10번 한도 중 1번
//   POST {action:'analysis', k, day, text} → Claude 분석 글 저장
//   POST {action:'telegram', k}         → 로터스 개인 방에 숫자 몇 줄 + 보고 링크
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CLARITY = Deno.env.get("CLARITY_TOKEN") || "";
const TG = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";
const OWNER = Deno.env.get("TELEGRAM_OWNER_CHAT_ID") || "";
const TEAM = Deno.env.get("TELEGRAM_CHAT_ID") || "";
// 2026-11-29 로터스 "새 보고 방(김부용·김윤 초대)": 아침 보고를 이 방(들)에도 보냄. 쉼표로 여러 개. 팀 방(TEAM)·1:1 방과 같으면 건너뜀
const REPORT_CHATS = (Deno.env.get("TELEGRAM_REPORT_CHAT_ID") || "").split(",").map((x) => x.trim()).filter((x) => /^-?\d+$/.test(x) && x !== TEAM && x !== OWNER);
const SELF = `${SB_URL}/functions/v1/daily-report`;
const VIEW = "https://newhealth.kr/crm/report.html";   // 보고 화면(CRM 사이트, 열쇠로 이 프로그램에서 JSON을 받아 그림)
const CORS = { "Access-Control-Allow-Origin": "https://newhealth.kr", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "content-type", "Vary": "Origin" };

const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}
async function keyOk(k: unknown) {
  if (typeof k !== "string" || !/^[0-9a-f]{48}$/.test(k)) return false;
  const rows = await db("daily_report_key?id=eq.1&select=k");
  return !!rows?.[0]?.k && rows[0].k === k;
}
function seoulYesterday() {
  const d = new Date(Date.now() + 9 * 3600e3 - 24 * 3600e3);
  return d.toISOString().slice(0, 10);
}
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const kst = (t: string | null | undefined) => (t ? esc(new Date(Date.parse(t) + 9 * 3600e3).toISOString().slice(5, 16).replace("T", " ")) : "-");
const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) + "%" : "-");

async function getReport(day: string) {
  const rows = await db(`daily_reports?day=eq.${day}&select=*`);
  return rows?.[0] || null;
}
async function patch(day: string, body: Record<string, unknown>) {
  await db(`daily_reports?day=eq.${day}`, { method: "PATCH", body: JSON.stringify(body), headers: { Prefer: "return=minimal" } });
}

async function clarity() {
  if (!CLARITY) return new Response("no CLARITY_TOKEN", { status: 500 });
  const r = await fetch("https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=1&dimension1=URL", {
    headers: { Authorization: `Bearer ${CLARITY}`, "Content-Type": "application/json" },
  });
  const text = await r.text();
  let body: unknown; try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 2000) }; }
  const day = seoulYesterday();
  if (!(await getReport(day))) await db("rpc/daily_report_build", { method: "POST", body: JSON.stringify({ p_day: day }) });
  await patch(day, { clarity: { status: r.status, body }, clarity_at: new Date().toISOString() });
  return new Response(`clarity ${r.status}`);
}

// Clarity 응답 → 주소별 한 줄 (같은 주소의 ?t= 다른 줄은 합침: 횟수는 더하고 스크롤은 평균)
const CL_COLS: [string, string, string][] = [
  ["방문", "Traffic", "totalSessionCount"], ["평균 스크롤%", "ScrollDepth", "averageScrollDepth"], ["활동 초", "EngagementTime", "activeTime"],
  ["헛클릭", "DeadClickCount", "subTotal"], ["분노 클릭", "RageClickCount", "subTotal"], ["빠른 뒤로", "QuickbackClick", "subTotal"],
  ["과한 스크롤", "ExcessiveScroll", "subTotal"], ["스크립트 오류", "ScriptErrorCount", "subTotal"],
];
function clarityRows(c: any) {
  const acc: Record<string, Record<string, number[]>> = {};
  const list = Array.isArray(c?.body) ? c.body : [];
  for (const m of list) {
    for (const it of m?.information || []) {
      const url = String(it.Url || it.URL || it.url || "");
      let path = url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "") || "/";
      try { path = decodeURIComponent(path); } catch { /* 그대로 */ }
      // 2026-12-02 로터스 "왜 주소가 없으면 매번 넣어줘야 돼?": 고정 목록(care-·cheon-trial·bloodcheck·check-new·/m숫자·/)을 없애고 들어온 주소를 모두 보임.
      //   관리 화면만 뺌. (전에는 /momse/·/hm-…/ 같은 새 페이지가 목록에 없어 표에서 빠졌음)
      if (/^\/(wp-admin|wp-login|wp-json|feed)\b|^\/xmlrpc/.test(path)) continue;
      for (const [lab, met, f] of CL_COLS) if (m.metricName === met && it[f] != null && !isNaN(+it[f])) ((acc[path] ||= {})[lab] ||= []).push(+it[f]);
    }
  }
  const out: Record<string, Record<string, string>> = {};
  for (const [p, r] of Object.entries(acc)) {
    out[p] = {};
    for (const [lab, v] of Object.entries(r)) {
      const n = lab === "평균 스크롤%" ? v.reduce((a, b) => a + b, 0) / v.length : v.reduce((a, b) => a + b, 0);
      out[p][lab] = String(Math.round(n));
    }
  }
  return out;
}

// 2026-12-02 로터스 "몸세 랜딩 유입·전환율, 사람에 따라 어떤 액션이 일어나고 안 일어나는지" — data.momse_an (sql/2026-12-02_momse_analysis.sql)
//   ① 유입 ② 단계(새 순서) ③ 신청 뒤 ④ 사람별 멈춘 곳 7묶음 + 나눔 + 목록(이름 그대로, 이 페이지만)
const MA_G = ["", "문자 안 엶", "첫 화면에서 나감", "물음 중간에 나감", "결과 봄 · 편지 안 엶", "편지 읽음 · 체험 안 함", "체험 신청 · 구매 안 함", "구매"];
// 2026-12-02 로터스 "새 랜딩을 만들면 말하지 않더라도 성과에 넣어 줘": 문자 링크가 가리키는 랜딩마다 한 줄(랜딩 이름을 코드에 적지 않음)
//   data.landing_perf = sql/2026-12-02_landing_perf.sql. 링크 연 분은 사이트 전체 기록 조각(WPCode 1034)이 적음
const landLabel = (s: string) => String(s || "").replace(/^enohealth\.co\.kr/, "") || "/";
function landingSection(LP: any, tr: (c: unknown[], cls?: string) => string, th: (c: string[]) => string) {
  if (!LP) return "";
  if (LP.error) return `<h2>랜딩별 성과</h2><div class="box">표를 만들지 못했습니다: ${esc(LP.error)}</div>`;
  const R: any[] = LP.lands || [];
  return `
<h2>랜딩별 성과 (문자 링크 기준 · 12/01부터 누적)</h2>
<div class="sub">새 랜딩도 문자 링크로 보내면 저절로 한 줄이 생깁니다. ${esc(LP.note || "")}</div>
<div class="wrap"><table>${th(["랜딩", "문자 보냄", "링크 연 분", "열람률 (연 분 ÷ 보냄)", "신청", "신청률 (신청 ÷ 연 분)", "문자 대비 신청률 (신청 ÷ 보냄)", "체험", "구매", "어제 보냄", "어제 연 분", "어제 신청", "보낸 날", "묶음 수"])}
${R.map((x) => tr([landLabel(x.land), x.sent, x.open, pct(x.open, x.sent), x.signup, pct(x.signup, x.open), pct(x.signup, x.sent), x.trial, x.buy,
    x.sent_yday, x.open_yday, x.signup_yday, x.first === x.last ? x.first : `${x.first}~${x.last}`, x.n_camps])).join("") || tr(["12/01부터 문자로 보낸 랜딩 없음"])}</table></div>`;
}

// 2026-12-07 로터스 "운세만 하지 않고 맥압, 혈관 체크 페이지도 다 봐야 돼" — data.landing_steps (sql/2026-12-07_landing_steps.sql)
//   funnel_steps 익명 방문 기록으로 랜딩마다(새 랜딩 저절로) 화면별 닿은 방문. 표에는 '화면'만 — 머문 시간(t30)·스크롤·대목(intro:·sec:·r:)·
//   판 표시(ab:·ty:)·뒤로(q_back) 같은 세부 기록과 작은 기록(방문의 2% 또는 3번 미만)은 접음. 맥압·혈관체크 먼저, 운세(따로 절 있음)는 맨 아래
const LS_PAGE: Record<string, string> = { bloodcheck: "혈관체크 /bloodcheck/", maekap: "맥압 /maekap/", momse: "혈맥 운세 /momse/" };
const LS_STEP: Record<string, string> = {
  intro: "첫 화면", open: "페이지 엶", "cta:start": "시작 누름", quiz: "퀴즈 답함", tblseen: "표 보임", qzseen: "퀴즈 보임", mklead: "풀이 보기 단추", loading: "분석 중", mkres: "결과",
  mkoffer: "체험 안내", gate: "결과 보기 동의", leadch: "연락처 확인", result: "결과", signup: "신청", resume: "이어 하기",
  "scr:year": "태어난 해", "scr:age": "나이 확인", "scr:confirm": "확인", "sec:offer_seen": "체험 제안 보임", "sec:trial_seen": "체험 제안 보임",
};
const LS_ORDER = ["maekap", "bloodcheck"];
const lsScreen = (s: string) => s === "cta:start" || /^scr:/.test(s) || !(/:/.test(s) || /^t\d+$/.test(s) || s === "q_back" || /seen$/.test(s));
// 아는 랜딩은 실제 화면 순서('q' = 물음 1, 2, …), 모르는 새 랜딩은 서버가 준 순서(방문 안에서 닿는 때)
const LS_SEQ: Record<string, string[]> = {
  maekap: ["intro", "quiz", "mklead", "loading", "mkres", "mkoffer"],
  bloodcheck: ["intro", "q", "gate", "leadch", "loading", "result"],
  momse: ["open", "cta:start", "scr:year", "scr:age", "scr:confirm", "q", "result", "signup", "resume"],
};
const lsRank = (page: string, st: string, i: number) => {
  const seq = LS_SEQ[page]; if (!seq) return i;
  const k = seq.indexOf(st); if (k >= 0) return k * 1000;
  const m = /^q0?(\d+)$/.exec(st); if (m && seq.includes("q")) return seq.indexOf("q") * 1000 + +m[1];
  return 900000 + i;
};
const lsStep = (s: string) => LS_STEP[s] ? `${LS_STEP[s]} (${s})` : /^q0?(\d+)$/.test(s) ? `물음 ${s.replace(/^q0?/, "")}` : s;
function landingStepsSection(LS: any, tr: (c: unknown[], cls?: string) => string, th: (c: string[]) => string) {
  if (!LS) return "";
  if (LS.error) return `<h2>랜딩 화면별 이탈</h2><div class="box">표를 만들지 못했습니다: ${esc(LS.error)}</div>`;
  const rank = (p: any) => (LS_ORDER.indexOf(p.page) + 1 || (p.page === "momse" ? 99 : 50));
  const P: any[] = [...(LS.pages || [])].sort((a, b) => rank(a) - rank(b));
  const way = (o: any) => Object.entries(o || {}).map(([k, v]) => `${k} ${v}`).join(" · ") || "-";
  return `
<h2>랜딩 화면별 이탈 (최근 7일 · ${esc(LS.from)}~${esc(LS.day)})</h2>
<div class="sub">맥압·혈관체크·운세 모두 · 새 랜딩도 기록이 쌓이면 저절로 나옵니다. 방문 대비 = 그 화면에 닿은 방문 ÷ 방문. PC 직접 방문엔 내부 확인이 섞임</div>
${P.map((p) => {
    const v = +p.visits || 0, cut = Math.max(3, v * 0.02);
    const S: any[] = (p.steps || []).map((x: any, i: number) => ({ ...x, r: lsRank(p.page, String(x.step), i) })).sort((a: any, b: any) => a.r - b.r), big = S.filter((x) => +x.n >= cut && lsScreen(String(x.step))), small = S.length - big.length;
    return `<h3 style="margin:16px 0 6px;font-size:16px">${esc(LS_PAGE[p.page] || p.page)} — 방문 ${v} (어제 ${p.visits_yday})</h3>
<div class="sub">들어온 길: ${esc(way(p.by_way))} · 어제: ${esc(way(p.by_way_yday))} · 폰 ${p.phone} · PC ${p.pc}${small ? ` · 세부·작은 기록 ${small}개 접음` : ""}</div>
<div class="wrap"><table>${th(["화면", "닿은 방문", "방문 대비", "문자로 온 방문", "어제"])}
${big.map((x) => tr([lsStep(x.step), x.n, pct(x.n, v), x.sms, x.yday])).join("") || tr(["기록 없음"])}</table></div>`;
  }).join("") || `<div class="box">최근 7일 기록 없음</div>`}`;
}

function momseSection(M: any, tr: (c: unknown[], cls?: string) => string, th: (c: string[]) => string) {
  if (!M) return "";
  if (M.error) return `<h2>혈맥 운세 분석</h2><div class="box">분석을 만들지 못했습니다: ${esc(M.error)}</div>`;
  const md2 = (s: string) => String(s || "").slice(5).replace("-", "/");
  const I = M.inflow || {}, F = M.funnel || {}, A = M.after || {};
  const fc = (F.cum || {}).code || {}, fn = (F.cum || {}).nocode || {}, yc = (F.yday || {}).code || {}, yn = (F.yday || {}).nocode || {};
  const STEPS: [string, string][] = [["open", "페이지 엶"], ["form_focus", "이름·전화 칸 누름(링크 없이)"], ["start", "신청 버튼(첫 화면)"], ["year", "띠 고름"], ["q1", "물음 1"], ["q10", "물음 10"], ["q19", "물음 19 (대부분 판의 마지막 물음)"], ["result", "결과 봄"], ["half", "결과 절반까지 읽음"], ["fin", "결과 끝까지 읽음"]];
  const stepRows = STEPS.map(([k, lab], i) => {
    const p = (o: any) => (i === 0 ? "" : pct(o[k] ?? 0, o.open ?? 0));   // 페이지 엶 대비 (누적 안에 옛 순서 방문이 섞여 '앞 단계 대비'는 100%를 넘을 수 있음)
    return tr([lab, fc[k] ?? 0, p(fc), fn[k] ?? 0, p(fn), yc[k] ?? 0, yn[k] ?? 0]);
  }).join("");
  const G: any[] = M.groups || [];
  const gN = (g: number) => (G.find((x) => x.g === g) || {}).n || 0;
  const reached = (g: number) => G.filter((x) => x.g >= g).reduce((s, x) => s + x.n, 0);
  const groupRows = [1, 2, 3, 4, 5, 6, 7].map((g) => tr([`${g}. ${MA_G[g]}`, gN(g), g === 1 ? "" : pct(reached(g), reached(g - 1)),
    (G.find((x) => x.g === g) || {}).sms || 0, (G.find((x) => x.g === g) || {}).web || 0])).join("");
  const X = M.cross || {};
  const crossTable = (key: string, title: string) => {
    const rows: any[] = X[key] || [];
    if (!rows.length) return "";
    return `<h3 style="font-size:15px;margin:14px 0 6px">${esc(title)}</h3><div class="wrap"><table>${th(["", "사람", ...[2, 3, 4, 5, 6, 7].map((g) => `${g}. ${MA_G[g]}`), "결과까지 간 비율"])}
${rows.map((r) => { const gs = r.g || {}; const res = [4, 5, 6, 7].reduce((s, g) => s + (gs[g] || 0), 0); const moved = r.n - (gs[1] || 0);
      return tr([r.val, r.n, ...[2, 3, 4, 5, 6, 7].map((g) => gs[g] || ""), moved ? `${pct(res, moved)} (연 분 ${moved} 중)` : "-"]); }).join("")}</table></div>`;
  };
  const P: any[] = M.people || [];
  // 12-02 로터스 "19번 이런 번호를 어디서 찾아?": 번호 대신 CRM [발송] 탭에 보이는 '처음 보낸 때 · 묶음 이름 · 보낸 그룹'
  const campLab: Record<string, string> = {};
  for (const c of I.camps || []) if (c.label) campLab[c.camp] = c.label;
  const yn2 = (b: unknown) => (b ? "O" : "");
  return `
<h2>혈맥 운세 분석 (${esc(md2(M.from))} ~ ${esc(md2(M.day))} · 12/01부터 누적)</h2>
<div class="sub">${esc(M.note || "")}</div>

<h3 style="font-size:15px;margin:14px 0 6px">① 어디서 들어왔나 (방문)</h3>
<div class="wrap"><table>${th(["경로", "누적 방문", "어제", "폰", "PC"])}
${(I.visits || []).map((v: any) => tr([v.src, v.n, v.yday, v.m, v.d])).join("") || tr(["없음"])}</table></div>
<h3 style="font-size:15px;margin:14px 0 6px">① 문자 묶음별 (사람 기준 · 문자 → 링크 연 분 → 신청)</h3>
<div class="wrap"><table>${th(["묶음", "판", "문자 보냄", "링크 연 분", "열람률 (연 분 ÷ 보냄)", "결과 봄", "신청", "신청률 (신청 ÷ 연 분)", "문자 대비 신청률 (신청 ÷ 보냄)", "어제 보냄", "1시간 안 엶"])}
${(I.camps || []).map((c: any) => tr([c.label || c.name, c.arm, c.sent, c.open, pct(c.open ?? 0, c.sent ?? 0), c.result, c.signup, pct(c.signup ?? 0, c.open ?? 0), pct(c.signup ?? 0, c.sent ?? 0), c.sent_yday, c.open_1h])).join("") || tr(["없음"])}
${(() => { const C: any[] = I.camps || []; if (C.length < 2) return ""; const S = (k: string) => C.reduce((a, c) => a + (Number(c[k]) || 0), 0); const se = S("sent"), op = S("open"), su = S("signup");
  return tr(["합계", "", se, op, pct(op, se), S("result"), su, pct(su, op), pct(su, se), S("sent_yday"), S("open_1h")]); })()}</table></div>
<div class="sub" style="margin-top:6px">링크 연 분 = 문자를 받고 링크를 눌러 들어온 사람 수(같은 분이 여러 번 열어도 1명). 위 '① 어디서 들어왔나'의 방문은 열린 횟수라 이보다 큽니다. 신청 = 이 묶음 문자를 받은 분 중 운세를 신청한 분.</div>
<div class="sub" style="margin-top:6px">보낸 시각별 링크 엶: ${(I.hours || []).map((h: any) => `${h.h}시 ${h.open}/${h.sent} (${h.pct ?? 0}%)`).join(" · ") || "없음"}</div>

<h3 style="font-size:15px;margin:14px 0 6px">② 페이지 안 단계 (방문 기준 · 새 순서: 신청 버튼이 첫 화면)</h3>
<div class="wrap"><table>${th(["단계", "문자 링크 누적", "엶 대비", "링크 없이 누적", "엶 대비", "어제 문자 링크", "어제 링크 없이"])}${stepRows}</table></div>
<div class="sub" style="margin-top:6px">결과를 못 보고 나간 방문이 마지막으로 본 물음: ${(F.q_last || []).map((q: any) => `${q.q}번 ${q.n}`).join(" · ") || "없음"}</div>

<h3 style="font-size:15px;margin:14px 0 6px">③ 신청 뒤 (운세 신청 손님 ${A.signed ?? 0}명 · 문자 ${A.by_src?.sms ?? 0} / 링크 없이 ${A.by_src?.web ?? 0})</h3>
<div class="box">혈맥 편지 연 분 ${A.letter_open ?? 0} → 끝까지 ${A.letter_fin ?? 0} → 체험 버튼 ${A.trial_btn ?? 0} → 체험 신청 ${A.trial ?? 0} → 입금 ${A.paid ?? 0} → 체험 편지 연 분 ${A.trial_pages ?? 0} → 구매 안내 연 분 ${A.buy_page ?? 0} → 구매 ${A.buy ?? 0}
신청 → 체험 ${pct(A.trial ?? 0, A.signed ?? 0)} · 체험 → 구매 ${pct(A.buy ?? 0, A.trial ?? 0)}</div>

<h3 style="font-size:15px;margin:14px 0 6px">④ 사람마다 어디서 멈췄나 (전화번호 1개 = 1명, 가장 앞까지 간 곳)</h3>
<div class="wrap"><table>${th(["멈춘 곳", "사람", "앞 단계 넘은 비율", "문자 받은 분", "링크 없이"])}${groupRows}</table></div>
${crossTable("age", "나이대별")}${crossTable("sex", "성별")}${crossTable("weak", "약한 기둥별 (12-02 07:54 이후 결과 본 분만)")}${crossTable("camp", "묶음(문구)별")}${crossTable("list", "보낸 그룹별 (묶음이 문자를 보낸 그룹)")}

<h3 style="font-size:15px;margin:14px 0 6px">④ 사람 목록 (문자 안 연 분 빼고 ${P.length}명${M.people_more ? ` · 외 ${M.people_more}명` : ""})</h3>
<div class="wrap"><table>${th(["손님", "멈춘 곳", "묶음", "나이", "성별", "띠", "약한 기둥", "물음", "결과 읽음", "연 편지", "체험 버튼", "체험", "입금", "구매", "문자 받음", "마지막 움직임"])}
${P.map((p: any) => tr([p.name || "-", `${p.g}. ${p.stage}`, p.camp ? `${campLab[p.camp] || p.list || "문자"}${p.arm && p.arm !== "A" ? " " + p.arm : ""}` : "링크 없이", p.age ?? "", p.sex || "", p.ddi || "", p.weak || "",
    p.qmax ? `${p.qmax}번까지` : "", p.res_read || "", p.letters ? `${p.letters}${p.let_fin ? " (끝까지 있음)" : ""}` : "", yn2(p.trial_btn), yn2(p.trial), yn2(p.paid), yn2(p.buy), p.sent || "", p.last || ""],
    p.g >= 5 ? "act" : "")).join("") || tr(["없음"])}</table></div>`;
}

function page(rep: any) {
  const d = rep.data || {};
  const rows: any[] = d.rows || [];
  const L: any[] = d.letters || [];
  const cl = clarityRows(rep.clarity);
  const clCols = CL_COLS.map((x) => x[0]);
  const tr = (cells: unknown[], cls = "") => `<tr${cls ? ` class="${cls}"` : ""}>${cells.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`;
  const th = (cells: string[]) => `<tr>${cells.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>엔오 아침 보고 ${esc(d.day)}</title>
<style>
:root{--ink:#2b2622;--sub:#7a6f66;--line:#e4d9cc;--m:#a5532f;--bg:#faf6f0;--good:#e6f2e6;--auto:#eeeeee;--new:#fff4d6}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 -apple-system,'Apple SD Gothic Neo','Noto Sans KR',sans-serif}
main{max-width:1100px;margin:0 auto;padding:16px}
h1{font-size:22px;margin:4px 0 2px}h2{font-size:18px;margin:26px 0 8px;color:var(--m)}
.sub{color:var(--sub);font-size:13px}
.box{background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px;white-space:pre-wrap}
.wrap{overflow-x:auto;background:#fff;border:1px solid var(--line);border-radius:12px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top;word-break:keep-all}
td:first-child{white-space:nowrap}
th{background:#f4e6d8;position:sticky;top:0;white-space:nowrap}tr.auto td{background:var(--auto);color:#888}tr.act td{background:var(--good)}tr.new td:first-child{box-shadow:inset 4px 0 0 #e0a400}
</style></head><body><main>
<h1>엔오 아침 보고 · ${esc(d.day)}</h1>
<div class="sub">표 만든 때 ${kst(rep.built_at)} · Clarity ${rep.clarity_at ? kst(rep.clarity_at) : "없음"} · 분석 ${rep.analysis_at ? kst(rep.analysis_at) : "아직"}</div>

<h2>Claude 분석</h2>
<div class="box">${rep.analysis ? esc(rep.analysis) : "아직 분석이 없습니다. 아래 표는 그대로 볼 수 있습니다."}</div>
${landingSection(d.landing_perf, tr, th)}
${momseSection(d.momse_an, tr, th)}
${landingStepsSection(d.landing_steps, tr, th)}

<h2>편지별 (최근 7일 · 자동 열람 의심 뺌)</h2>
<div class="wrap"><table>${th(["편지", "받은 분", "연 분", "개봉율", "끝까지", "행동", "7일 안 신청", "어제 받음", "어제 연 분", "자동 열람"])}
${L.map((x) => tr([x.letter, x.sent, x.opened, pct(x.opened, x.sent), `${x.fin}/${x.opened}`, `${x.act}/${x.opened}`, x.applied, x.sent_y, x.opened_y, x.auto])).join("")}</table></div>

<h2>어제 체험 신청 (${(d.applicants || []).length}명)</h2>
<div class="wrap"><table>${th(["손님", "담당", "유입", "체크", "신청", "경로", "신청 전 연 편지", "체험상태", "주소", "입금"])}
${(d.applicants || []).map((a: any) => tr([a.name, a.tm, a.source, a.checked, a.applied, a.path, a.letters || "-", a.status, a.addr ? "O" : "X", a.paid ? "O" : "X"])).join("") || tr(["없음"])}</table></div>

<h2>체험 → 구매 (최근 21일 체험)</h2>
<div class="wrap"><table>${th(["손님", "담당", "체험 발송", "읽은 체험 편지", "손님이 적은 기록", "구매"])}
${(d.trial || []).map((a: any) => tr([a.name, a.tm, a.shipped || "-", a.letters_read || "-", a.rec || "-", a.bought ? "O" : "X"])).join("") || tr(["없음"])}</table></div>

<h2>이어서 하기 문자 (최근 7일)</h2>
<div class="wrap"><table>${th(["손님", "보냄", "그 뒤 신청"])}
${(d.tview || []).map((a: any) => tr([a.name, a.sent, a.applied || "-"])).join("") || tr(["없음"])}</table></div>

<h2>Clarity 페이지별 (어제 24시간)</h2>
<div class="wrap"><table>${th(["주소", ...clCols])}
${Object.entries(cl).sort((a, b) => +(b[1]["방문"] || 0) - +(a[1]["방문"] || 0)).map(([p, r]) => tr([p, ...clCols.map((c) => r[c] ?? "")])).join("") || tr([rep.clarity ? `가져오기 결과 ${rep.clarity.status}` : "없음"])}</table></div>

<h2>손님별 (최근 7일 받은 편지 · 노란 줄 = 어제 받음 · 초록 = 버튼 누름 · 회색 = 자동 열람 의심)</h2>
<div class="wrap"><table>${th(["손님", "담당", "편지", "문자 받음", "개봉", "조회", "이탈 대목", "머뭇 대목", "행동", "행동 대목", "결과"])}
${rows.map((r) => tr([r.name, r.tm, r.letter, r.sent,
    r.open ? `O (${r.open_min}분 뒤)` : "X",
    r.open ? `${r.depth} · ${r.secs}초` : "-",
    r.drop || "-", r.hes ? `${r.hes} ${r.hes_secs}초${r.hes_secs > 300 ? " (창 열어 둔 듯)" : ""}` : "-",
    r.act || "-", r.act_at || "-", [r.applied ? `체험신청 ${r.applied}` : "", r.bought ? "구매" : ""].join(" ").trim()],
    [r.auto ? "auto" : r.act ? "act" : "", r.new ? "new" : ""].join(" ").trim())).join("")}</table></div>
<p class="sub">이 페이지는 로터스님만 보는 주소입니다. 다른 곳에 붙여 넣지 마세요.</p>
</main></body></html>`;
}
// ── 화면 코드 끝 (scripts/daily/report_html_build.mjs 가 여기까지 떼어 감) ──

// 2026-11-29 로터스 "시간대별 반응을 텔레그램으로": [발송] 문자 보낸 시각별 숫자(sql/2026-11-29_send_hour_stats_telegram.sql). 이름 없음.
//   함수가 아직 없거나 실패하면 이 줄들만 빠지고 보고는 그대로 나감
async function sendHourLines(day: string): Promise<string[]> {
  try {
    const st = await db("rpc/send_hour_stats", { method: "POST", body: JSON.stringify({ p_day: day }) });
    const Y: any[] = st?.yday || [], W: any[] = st?.last7 || [];
    if (!Y.length && !W.length) return [];
    const row = (x: any) => `${x.h}시 보냄 ${x.sent} · 연 분 ${x.opened}(${pct(x.opened, x.sent)}) · 1시간 안 ${x.opened_1h} · 신청 ${x.signed}`;
    const out = ["", "⏰ 문자 시간대별 (어제)"];
    if (Y.length) out.push(...Y.map(row)); else out.push("어제 보낸 문자 없음");
    const best = W.filter((x) => x.sent >= 20).sort((a, b) => b.opened / b.sent - a.opened / a.sent)[0];
    if (best) out.push(`7일 동안 가장 많이 연 시각: ${best.h}시 ${pct(best.opened, best.sent)} (보냄 ${best.sent})`);
    return out;
  } catch (_e) { return []; }
}
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
async function newReportLines(day: string, rep: any = null): Promise<string[]> {
  const weekly = new Date(Date.now() + 9 * 3600e3).getUTCDay() === 1;   // 오늘(서울)이 월요일
  let v: any;
  try { v = await db("rpc/morning_report_v2", { method: "POST", body: JSON.stringify({ p_day: day, p_weekly: weekly }) }); }
  catch (e) { return [`☀️ 엔오건강연구소 아침 보고 ${md(day)}`, `새 보고를 만들지 못했습니다: ${String(e).slice(0, 120)}`]; }
  const S = v?.sms || {}, G = v?.signup || {}, L = v?.letters || {}, B = v?.buy || {};
  // 2026-11-30 로터스 "텔레그램 보고에 혈맥 흐름 더해줘 … 1:1 보고도 공동방에": 묶음·판별 줄, 운세 단계, 체험 편지·구매 안내, 손님별(이름 가림)
  //   sql/2026-11-30_morning_report_hm_ext.sql. 함수가 없거나 실패하면 이 줄들만 빠지고 보고는 11-29 판 그대로
  let X: any = null;
  try { X = await db("rpc/morning_report_hm_ext", { method: "POST", body: JSON.stringify({ p_day: day }) }); } catch (_e) { X = null; }
  const camps: any[] = X?.camps || [];
  // 12-02 로터스 "번호를 어디서 찾아?": 묶음은 번호 대신 CRM [발송] 탭에 보이는 '처음 보낸 때 · 묶음 이름 · 보낸 그룹'(momse_an label), 손님 줄은 보낸 그룹 이름
  const LAB: Record<string, string> = {}, GRP: Record<string, string> = {};
  for (const c of rep?.data?.momse_an?.inflow?.camps || []) if (c.label) { LAB[c.camp] = c.label; GRP[c.camp] = String(c.label).split(" · ").slice(2).join(" · "); }
  const campLines: string[] = [];
  if (camps.length > 1) {   // 묶음이 둘 이상이거나 A·B가 있으면 묶음·판마다 한 줄
    for (const c of camps) {
      const tag = camps.some((y) => y.camp === c.camp && y.arm !== c.arm) ? ` ${c.arm}` : "";
      campLines.push(`   · ${LAB[c.camp] || String(c.name || "묶음").slice(0, 20)}${tag}: 보냄 ${c.sent} → 연 분 ${c.opened} (${pct(c.opened, c.sent)}) → 운세 결과 ${c.result} → 신청 ${c.signup}`);
    }
  }
  const U = X?.unse || null, P = X?.pages || null;
  const out = [
    `☀️ 엔오건강연구소 아침 보고 (어제 ${md(day)})`,
    "",
    `📨 문자 보냄 ${S.sent ?? 0} → 링크 연 분 ${S.opened ?? 0} (${pct(S.opened ?? 0, S.sent ?? 0)})`,
    ...campLines,
    ...(U ? [`🔮 운세 단계  엶 ${U.open ?? 0} → 띠 ${U.year ?? 0} → 물음 ${U.q ?? 0} → 결과 ${U.result ?? 0} → 신청 ${U.signup ?? 0}`] : []),
    `🔮 새 신청 ${G.all ?? 0}명 (운세 ${G.unse ?? 0} · 블로그 등 그 밖 ${Math.max(0, (G.all ?? 0) - (G.unse ?? 0))}) · 그중 문자 받았던 분 ${G.by_sms ?? 0}`,   // 2026-11-29 로터스 "그렇게 바꿔줘"
    `✉️ 혈맥 편지 받은 분 ${L.received ?? 0} · 연 분 ${L.opened ?? 0} · 체험 버튼 ${L.cta_trial ?? 0}`,
    ...(P ? [`📖 체험 편지 연 분 ${P.trial ?? 0} · 구매 안내 연 분 ${P.buy ?? 0}`] : []),
    `🧪 체험 신청 ${B.trial ?? 0} · 💳 구매 ${B.buy ?? 0}`,
  ];
  const people: any[] = X?.people || [];
  if (people.length) {
    const multi = new Set(camps.map((c) => c.camp)).size > 1;
    out.push("", "👤 어제 손님별 (문자 받은 분 중 움직인 분)");
    const ab = (camp: unknown) => new Set(camps.filter((c) => c.camp === camp).map((c) => c.arm)).size > 1;
    for (const p of people) {
      const tag = [multi ? (GRP[p.camp] ? `${GRP[p.camp]} 그룹` : "") : "", ab(p.camp) ? p.arm : ""].filter(Boolean).join(" ");
      out.push(`${p.nm}${tag ? " " + tag : ""} · ${p.what}`);
    }
    if (X.people_more > 0) out.push(`… 외 ${X.people_more}명`);
  }
  // 2026-12-02 로터스 "몸세 랜딩 유입·전환·사람별": 혈맥 운세 12/01부터 누적 사람 기준 요약 (data.momse_an, 이름 없음)
  const MA = rep?.data?.momse_an;
  if (MA && !MA.error && Array.isArray(MA.groups) && MA.groups.length) {
    const G: any[] = MA.groups;
    const n = (g: number) => (G.find((x) => x.g === g) || {}).n || 0;
    const reach = (g: number) => G.filter((x) => x.g >= g).reduce((a, x) => a + x.n, 0);
    const all = reach(1);
    const vis: any[] = MA.inflow?.visits || [];
    const web = vis.filter((v) => v.src !== "문자 링크").reduce((a, v) => a + (v.n || 0), 0);
    out.push("", `🧭 혈맥 운세 12/01부터 누적 (사람 기준, ${md(String(MA.from))}~${md(String(MA.day))})`,
      `받음 ${all} → 링크 엶 ${reach(2)} (${pct(reach(2), all)}) → 물음 시작 ${reach(3)} → 결과 ${reach(4)} → 편지 엶 ${reach(5)} → 체험 ${reach(6)} → 구매 ${n(7)}`,
      `멈춘 곳: 첫 화면 ${n(2)} · 물음 중간 ${n(3)} · 결과 뒤 편지 안 엶 ${n(4)} · 편지 뒤 체험 안 함 ${n(5)} · 체험 뒤 구매 안 함 ${n(6)}`,
      `링크 없이 온 방문 ${web} · 링크 없이 신청 ${MA.after?.by_src?.web ?? 0}`);
  }
  // 12-02 로터스 "새 랜딩도 말하지 않아도 성과에": 문자 링크가 가리키는 랜딩마다 한 줄(data.landing_perf, 사람 기준).
  //   예전 '문자 묶음 합계' 줄(momse_an 묶음 합)은 /momse/ 줄과 같은 숫자라 이 줄로 바꿈 — 숫자 출처 하나
  const LP = rep?.data?.landing_perf;
  const LR: any[] = LP && !LP.error ? LP.lands || [] : [];
  if (LR.length) {
    out.push("", `🌐 랜딩별 성과 (문자 링크 기준, 12/01부터 누적)`);
    for (const x of LR) {
      out.push(`${landLabel(x.land)}: 문자 ${x.sent} → 링크 연 분 ${x.open} (열람률 ${pct(x.open, x.sent)}) → 신청 ${x.signup} (연 분 대비 신청률 ${pct(x.signup, x.open)} · 문자 대비 신청률 ${pct(x.signup, x.sent)})` +
        (x.trial || x.buy ? ` → 체험 ${x.trial} · 구매 ${x.buy}` : "") + (x.sent_yday ? ` · 어제 ${x.sent_yday} → ${x.open_yday} → ${x.signup_yday}` : ""));
    }
  }
  out.push(...(await sendHourLines(day)));
  const C: any[] = v?.cumulative || [];
  if (weekly && C.length) {
    const sinces = [...new Set(C.map((x) => String(x.since)))];
    out.push("", `📊 혈맥 편지 누적${sinces.length === 1 ? ` (${md(sinces[0])}부터)` : ""}`);
    const ok = C.filter((x) => x.received >= 30);
    const worst = ok.length >= 2 ? ok.slice().sort((a, b) => a.opened / a.received - b.opened / b.received)[0] : null;
    for (const x of C) {
      const d = String(x.page).replace("hm-d", "D");
      const from = sinces.length > 1 ? ` · ${md(String(x.since))}부터` : "";
      out.push(x.received >= 30
        ? `${d} 받음 ${x.received} · 연 분 ${pct(x.opened, x.received)} · 끝까지 ${pct(x.fin, x.received)} · 체험 버튼 ${x.trial_btn}${from}${worst && worst.page === x.page ? " ← 가장 덜 열림" : ""}`
        : `${d} 받음 ${x.received} (30명 미만, 판단 보류)${from}`);
    }
  }
  return out;
}
async function telegram(k: string) {
  if (!TG || !OWNER || OWNER === TEAM) return new Response("owner chat missing", { status: 500 });
  const day = seoulYesterday();
  let rep = await getReport(day);
  if (!rep) { await db("rpc/daily_report_build", { method: "POST", body: JSON.stringify({ p_day: day }) }); rep = await getReport(day); }
  // 2026-11-29 로터스 "그동안 보고한 것은 폐기하고 새롭게": 문자 → 운세 신청 → 혈맥 편지 → 체험 → 구매 (sql/2026-11-29_morning_report_v2.sql)
  //   월요일 아침에는 혈맥 편지 누적(편지마다 report_letter_since 날짜부터, 30명 미만은 판단 보류)을 덧붙임. 숫자만, 이름 없음
  const lines = await newReportLines(day, rep);
  // 2026-12-02: 보고 페이지 링크(06:30 분석 글·손님별 표)는 로터스님 1:1 방에만 — 열쇠가 든 주소라 공동 방에는 안 보냄
  const ownerText = [...lines, "", `📄 분석 글·자세한 표: ${VIEW}?k=${k}&d=${day}`].join("\n");
  const r = await fetch(`https://api.telegram.org/bot${TG}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: OWNER, text: ownerText, disable_web_page_preview: true }),
  });
  if (r.ok) await patch(day, { sent_at: new Date().toISOString() });
  const more: string[] = [];
  for (const chat of REPORT_CHATS) {
    const r2 = await fetch(`https://api.telegram.org/bot${TG}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: lines.join("\n"), disable_web_page_preview: true }),
    });
    more.push(`${chat}:${r2.status}`);
  }
  return new Response(`telegram ${r.status}${more.length ? " · 보고 방 " + more.join(", ") : ""}`);
}

Deno.serve(async (req) => {
  try {
    const u = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (req.method === "GET") {
      const k = u.searchParams.get("k");
      const json = u.searchParams.get("format") === "json";
      // 2026-11-08: Supabase 주소는 웹페이지(HTML)를 글자로만 보냄 → 화면은 CRM 사이트 report.html에서 그림. 여기서는 그쪽으로 넘김
      if (!json) return new Response(null, { status: 302, headers: { Location: `${VIEW}?${u.searchParams.toString()}` } });
      if (!(await keyOk(k))) return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { ...CORS, "Content-Type": "application/json" } });
      const day = /^\d{4}-\d{2}-\d{2}$/.test(u.searchParams.get("d") || "") ? u.searchParams.get("d")! : seoulYesterday();
      const rep = await getReport(day);
      if (!rep) return new Response(JSON.stringify({ error: `보고 없음 ${day}` }), { status: 404, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
      return new Response(JSON.stringify(rep), { headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    let p: any = {};
    try { p = await req.json(); } catch { return new Response("bad json", { status: 400 }); }
    if (!(await keyOk(p.k))) return new Response("not found", { status: 404 });
    if (p.action === "clarity") return await clarity();
    if (p.action === "telegram") return await telegram(p.k);
    // 2026-11-29 봇이 들어가 있는 단톡방 번호 찾기(새 보고 방 설정용) — 최근 봇 소식에서 단톡방 이름·번호만
    if (p.action === "chats") {
      const u2 = await fetch(`https://api.telegram.org/bot${TG}/getUpdates?allowed_updates=${encodeURIComponent('["message","my_chat_member"]')}`);
      const j = await u2.json().catch(() => ({}));
      const seen: Record<string, string> = {};
      for (const up of (j.result || [])) {
        const c = up?.my_chat_member?.chat || up?.message?.chat;
        if (c && (c.type === "group" || c.type === "supergroup")) seen[String(c.id)] = String(c.title || "");
      }
      return new Response(JSON.stringify({ ok: j.ok, groups: Object.entries(seen).map(([id, title]) => ({ id, title })) }), { headers: { "Content-Type": "application/json; charset=utf-8" } });
    }
    if (p.action === "build") {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(p.day || "") ? p.day : seoulYesterday();
      await db("rpc/daily_report_build", { method: "POST", body: JSON.stringify({ p_day: day }) });
      return new Response(`built ${day}`);
    }
    if (p.action === "analysis") {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(p.day || "") ? p.day : seoulYesterday();
      if (typeof p.text !== "string" || !p.text.trim()) return new Response("no text", { status: 400 });
      if (!(await getReport(day))) return new Response("no report", { status: 404 });
      await patch(day, { analysis: p.text.slice(0, 20000), analysis_at: new Date().toISOString() });
      return new Response(`analysis saved ${day}`);
    }
    return new Response("unknown action", { status: 400 });
  } catch (e) {
    return new Response(`error ${String(e).slice(0, 300)}`, { status: 500 });
  }
});
