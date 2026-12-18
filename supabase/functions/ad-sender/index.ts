// =====================================================================
// Supabase Edge Function: ad-sender   (2026-11-10, 계획 docs/작업계획_기존DB_자동광고문자_2026-11-09-2.md)
// 2026-11-26 CRM [발송]: link_base가 있는 묶음은 문구의 {링크} → link_base?c=손님코드, arm 'B'면 body_b (sql/2026-11-26_send_step2_tables.sql)
// 기존 DB 광고 문자를 묶음(ad_campaigns)별로 정한 날·시간·양만큼 나눠 보낸다. 1분마다(pg_cron) 불린다.
// 기존 자동 문자(sms-engine)와는 따로 움직이고, 그 표·문구를 건드리지 않는다.
//   묶음 상태 '시험' : 시험 번호(test_to)에만 한 번 보내고 '준비'로 돌아감
//   묶음 상태 '진행' : ad_claim()이 골라 준 사람에게만 보냄(제외 규칙·하루량·시각은 DB 함수가 정함)
//   그 밖(준비·멈춤·끝) : 아무것도 안 함
// 못 바꾸는 것: 밤 9시 ~ 아침 8시에는 절대 보내지 않는다. 문구 형식(머리말·이름·080·주소)이 어긋나면 보내지 않는다.
// 설치: Edge Functions → 새 함수 이름 ad-sender → 이 코드 → Verify JWT 끔
//       (실행은 x-cron-key 헤더가 sms_settings.cron_key와 같을 때만. RELAY_TOKEN은 sms-engine이 쓰는 것과 같은 Secret)
// =====================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SITE = "https://newhealth.kr";   // funnel-engine 복제본: 손님 링크는 newhealth.kr
const RELAY_SITE = "https://enohealth.co.kr";   // 문자 중계(알리고)는 로터스 사이트 그대로
const HEAD = "(광고)[혈관경보_엔오건강]";
const OPTOUT_LINE = "무료수신거부 080-877-5649";   // 로터스 확인 2026-11-10
const MAX_PER_CALL = 15;                            // 중계가 한 통씩 차례로 보내므로 한 번에 15통까지만
const MIN_BALANCE = 20;                             // 알리고 장문 잔여가 이보다 적으면 멈춤
// 2026-12-09 로터스 "다시 이런 일이 생기면 알아서 다시 발송": 카페24 서버가 알리고에 닿지도 못한 실패
//   (cURL 6 주소 못 찾음 · cURL 7 연결 못 함)는 문자가 안 나간 것이 확실하므로 '대기'로 되돌려 다음 1분에 다시 보낸다.
//   시간 초과(cURL 28) 같은 '갔는지 모르는' 실패는 넣지 않는다(두 번 받을 수 있음).
//   연달아 NET_RETRY_MAX번(1분마다 = 약 1시간) 닿지 못하면 그때 멈춤.
const NOT_SENT = /cURL error (6|7):|Could not resolve host|Failed to connect to/i;
const NET_RETRY_MAX = 60;

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

function serviceKey(): string {
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "string" && parsed) return parsed;
      const entries = Object.entries(parsed).filter(([, v]) => typeof v === "string" && v) as [string, string][];
      const preferred = entries.find(([k]) => /secret|service_role/i.test(k));
      if (preferred) return preferred[1];
      if (entries.length) return entries[0][1];
    } catch (_e) { /* ignore */ }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
}

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
function kst(d = new Date()) { return new Date(d.getTime() + 9 * 3600000); }
function hourKST() { return kst().getUTCHours(); }
function hmKST() { const k = kst(); return String(k.getUTCHours()).padStart(2, "0") + ":" + String(k.getUTCMinutes()).padStart(2, "0"); }
function ymdKST() { return kst().toISOString().slice(0, 10); }
function isoDowKST() { const d = kst().getUTCDay(); return d === 0 ? 7 : d; }   // 1 월 … 7 일

// 지금이 이 묶음을 보낼 때인지(같은 판정을 DB 함수 ad_claim이 한 번 더 한다)
function inWindow(c: Row): boolean {
  const now = hmKST();
  return ymdKST() >= String(c.start_date) && String(c.send_days).includes(String(isoDowKST())) &&
    now >= String(c.send_from).slice(0, 5) && now < String(c.send_to).slice(0, 5);
}

export function buildText(body: string, name: string | null, link = "", vars: Row | null = null): string {
  const nm = String(name ?? "").trim();
  let t = String(body).replace(/\r/g, "").split("{이름}님").join(nm ? `${nm}님` : "고객님").split("{이름}").join(nm || "고객");
  if (link) t = t.split("{링크}").join(link);   // 2026-12-02 로터스 "링크를 한 번 더": {링크} 두 곳까지 모두 같은 개인 링크로
  t = t.split("{오랜만}").join(sinceText(vars && vars.last_sms));   // 2026-11-26 손님별 마지막 문자 날짜
  t = t.split("{걱정}").join(worryLine(vars && vars.worry));        // 2026-11-26 상담 메모 걱정 한 줄
  // 2026-12-10 로터스 "3일로 받은 분들께 처음 보내는 문자처럼 다시": 체험 이어서 하기(tview)와 같은 손님별 점수 줄. 없으면 그 줄을 통째로 뺌
  const sc = String((vars && vars.score) || "").trim();
  t = sc ? t.split("{점수줄}").join(sc) : t.split("{점수줄}\n").join("").split("{점수줄}").join("");
  return t.trim();
}
// 2026-11-26 (로터스 승인 신작로 첫 문자 A·B): "지난 10월 3일 이후 두 달 만에" / "2025년 2월 28일 이후 1년 9개월 만에" / 기록 없음 "오랜만에"
const KO_MON = ["", "한", "두", "석", "넉"];
export function sinceText(last: unknown, now = kst()): string {
  const s = String(last || "");
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return "오랜만에";
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  const ny = now.getUTCFullYear(), nm = now.getUTCMonth() + 1, nd = now.getUTCDate();
  const months = (ny - y) * 12 + (nm - m) - (nd < d ? 1 : 0);
  if (months < 1) return "오랜만에";
  const yy = Math.floor(months / 12), mm = months % 12;
  const span = yy ? `${yy}년${mm ? ` ${mm}개월` : ""}` : (mm <= 4 ? `${KO_MON[mm]} 달` : `${mm}개월`);
  return `${y === ny ? "지난 " : `${y}년 `}${m}월 ${d}일 이후 ${span} 만에`;
}
const WORRY: Record<string, string> = {
  안잡힘: "지난번 상담 때 약을 드셔도 혈압이 잘 안 잡힌다고 걱정하셨는데, 요즘 혈압은 어떠신지요?",
  혈압: "지난번 상담 때 혈압을 걱정하셨는데, 요즘 혈압은 어떠신지요?",
  혈당: "지난번 상담 때 혈당을 걱정하셨는데, 요즘은 좀 어떠신지요?",
  관절: "지난번 상담 때 무릎이 불편하다고 하셨는데, 요즘은 좀 어떠신지요?",
  콜레스테롤: "지난번 상담 때 콜레스테롤을 걱정하셨는데, 요즘은 좀 어떠신지요?",
  가족: "지난번 상담 때 가족분 건강을 많이 걱정하셨는데, 요즘은 다들 평안하신지요?",
};
export function worryLine(w: unknown): string { return WORRY[String(w || "")] || "올 한 해도 건강하게 잘 지내셨는지요?"; }
// 2026-11-26 개인 링크: 묶음에 link_base가 있으면 사람마다 link_base?c=코드
function linkOf(c: Row, code: unknown, arm: unknown = "A", trialCode: unknown = ""): string {
  const base = arm === "B" && c.link_base_b ? c.link_base_b : c.link_base;   // 2026-11-26 B안이 다른 랜딩이면 그곳으로
  if (base && /^[A-Za-z0-9]{8}$/.test(String(code || ""))) return `${base}?c=${code}`;
  // 2026-12-10: 체험 페이지(cheon-trial) 묶음은 손님 결과 코드로 ?t= (sms-engine tview와 같은 개인 링크)
  if (base === `${SITE}/cheon-trial/` && /^[0-9a-f]{12}$/.test(String(trialCode || ""))) return `${base}?t=${trialCode}`;
  return "";
}
// 2026-11-29 로터스 "건강운세 머리말은 유입 랜딩 문자에만": 휴대폰 굵은 제목 = 그 문자의 첫 줄(문자 틀마다 자기 머리말).
//   첫 줄이 (광고)로 시작하지 않거나 알리고 장문 제목 한도(44바이트)를 넘으면 묶음 제목(c.title)
// 2026-11-29 로터스 "문자를 열면 굵은 제목 없이 바로 [Web발신] (광고)…": 제목 칸을 비워 보냄. 되돌리려면 false
const NO_TITLE = true;   // (빈 제목은 알리고·휴대폰이 본문 앞부분을 잘라 채워서 지저분 → 아래 고정 제목을 씀)
// 2026-11-29 로터스 선택: 굵은 제목 = "엔오건강연구소" (모든 문자 같게)
const FIXED_TITLE = "엔오건강연구소";
function titleFor(_text: string, c: Row, name: unknown = null): string {
  // 2026-12-01 로터스 "갤럭시는 제목만 보인다 → 문자마다 휴대폰 제목": 묶음 title(문자 틀의 '휴대폰 제목'에서 옴)이 알맞으면 그것,
  //   2026-12-01 로터스 "문자 제목은 모두 우리가 지정 · 광고 문자는 제목에도 (광고)": 적은 제목 그대로((광고) 포함).
  //   비었거나 '엔오건강'(옛 기본값)·44바이트(알리고 장문 제목 한도) 넘으면 '엔오건강연구소'
  // 2026-12-02 로터스 "문자 앱 목록에 이름이 보이게": 제목의 {이름}도 본문처럼 손님 이름으로(없으면 '고객').
  //   이름을 넣어 44바이트를 넘으면 이름 부분만 뺀 제목, 그래도 안 되면 '엔오건강연구소'
  const raw = String(c.title || "").trim();
  const nm = String(name ?? "").trim();
  const fill = (s: string) => s.split("{이름}님").join(nm ? `${nm}님` : "고객님").split("{이름}").join(nm || "고객");
  const bytes = (s: string) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);
  const ok = (s: string) => !!s && s !== "엔오건강" && !/[{}]/.test(s) && bytes(s) <= 44;
  const t = fill(raw);
  if (ok(t)) return t;
  const t2 = raw.replace(/\{이름\}(님)?(의|,)?\s*/g, "").replace(/\s{2,}/g, " ").trim();
  if (ok(t2)) return t2;
  return NO_TITLE ? FIXED_TITLE : FIXED_TITLE;
}
// 2026-11-29 로터스 "광고 글자가 두 번 안 나오게": (광고)는 본문 첫 줄에만, 굵은 제목에서는 뺀다
export function noAd(t: string): string { return String(t || "").replace(/^\s*\(광고\)\s*/, "").trim() || String(t || "").trim(); }
function bodyOf(c: Row, arm: unknown): string { return arm === "B" && c.body_b ? c.body_b : c.body; }

// 보내기 직전 문구 점검(어기면 안 보냄). DB 함수 ad_body_problems와 같은 규칙
export function textProblems(text: string, shortUrl: string, link = "", linkMode = false): string[] {
  // 2026-12-02 로터스 "문자 규칙은 너 의견대로": 법(맨 앞 (광고)·무료 수신거부)과 사고 방지(링크·빈칸)만 남김. DB 함수 ad_body_problems2와 같은 규칙
  const ls = text.split("\n");
  const bad: string[] = [];
  if (!/^\(광고\)/.test(ls[0] || "")) bad.push("첫 줄 머리말");
  if (!text.includes("무료수신거부 080-877-5649")) bad.push("무료수신거부 줄");
  const urls = text.match(/https?:\/\/\S+/g) || [];
  if (linkMode) {
    if (urls.length > 2 || (urls.length > 0 && (!link || urls.some((u) => u !== link) || !/^https:\/\/enohealth\.co\.kr\/([a-z0-9_\/-]+\/\?c=[A-Za-z0-9]{8}|cheon-trial\/\?t=[0-9a-f]{12})$/.test(link)))) bad.push("개인 링크");
  } else if (urls.length !== 1 || urls[0] !== shortUrl || !/^https:\/\/enohealth\.co\.kr\/m\d+$/.test(shortUrl)) bad.push("주소");
  if (/[{}]/.test(text)) bad.push("채워지지 않은 빈칸");
  return bad;
}

async function relay(payload: Row): Promise<{ status: number; body: Row | null; err: string }> {
  try {
    const r = await fetch(`${RELAY_SITE}/wp-json/eno/v1/sms`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: Deno.env.get("RELAY_TOKEN") || "", ...payload }),
    });
    const b = await r.json().catch(() => null);
    return { status: r.status, body: b, err: "" };
  } catch (e) { return { status: 0, body: null, err: String(e) }; }
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey());
  const { data: st, error: stErr } = await sb.from("sms_settings").select("cron_key").eq("id", 1).single();
  if (!st) return new Response("forbidden: settings-unreadable " + (stErr ? stErr.message : "no-row"), { status: 403 });
  if ((req.headers.get("x-cron-key") || "") !== st.cron_key) return new Response("forbidden: key-mismatch", { status: 403 });

  const h = hourKST();
  if (h < 8 || h >= 21) return new Response("quiet hours");   // 밤 9시 ~ 아침 8시 금지 — 설정으로 못 바꿈

  const { data: camps, error: cErr } = await sb.from("ad_campaigns").select("*").in("status", ["시험", "진행"]).order("id");
  if (cErr) return new Response("error: " + cErr.message, { status: 500 });
  const due = (camps || []).filter((c: Row) => c.status === "시험" || inWindow(c));
  if (!due.length) return new Response("nothing");

  // 알리고 연결·잔여·테스트 모드 확인(문자 안 보냄)
  const ping = await relay({ ping: 1 });
  const aligoOk = ping.body && ping.body.ok === true;
  const aligoTest = !!(ping.body && ping.body.test);
  const lmsLeft = Number(ping.body && ping.body.aligo && ping.body.aligo.LMS_CNT);
  const out: Row[] = [];

  for (const c of due as Row[]) {
    const pause = async (why: string) => { await sb.from("ad_campaigns").update({ status: "멈춤", note: why }).eq("id", c.id); };

    // ---------- 시험: 시험 번호에만 한 번 ----------
    if (c.status === "시험") {
      const tests = Array.from(new Set(String(c.test_to || "").split(/[,\s]+/).map(digits).filter((x) => /^010\d{8}$/.test(x)))).slice(0, 3);
      const { data: first } = await sb.from("ad_recipients").select("name, code, vars").eq("campaign_id", c.id).eq("status", "대기").order("id").limit(1);
      const f0 = first && first[0] ? first[0] : { name: "홍길동", code: "", vars: null };
      // 2026-11-29 로터스 "내 이름으로 오게 했는데 박철휘님으로 나온다": 시험 번호가 [명단]에 있으면 그 사람의 이름·손님 코드(링크)로.
      //   없으면 이름은 '고객님', 링크는 받는 사람 첫 줄 것(링크 칸 점검용) — 예전처럼 다른 손님 이름이 시험 문자에 나오지 않게
      const { data: mine } = tests.length ? await sb.from("contacts").select("name, phone, code").in("phone", tests) : { data: [] };
      const lm = !!c.link_base || !!c.from_crm;   // 2026-12-02 CRM 묶음은 링크 0~2개 규칙
      const perTo = tests.map((to) => {
        const m = (mine || []).find((x: Row) => x.phone === to);
        const nm = m ? m.name : null, code = m && m.code ? m.code : f0.code, vars = m ? null : f0.vars;
        const tc = (vars || f0.vars || {}).t;   // 2026-12-10 체험 링크용 결과 코드
        const linkA = linkOf(c, code, "A", tc), linkB = linkOf(c, code, "B", tc);
        const texts = [buildText(c.body, nm, linkA, vars)].concat(lm && c.body_b ? [buildText(c.body_b, nm, linkB, vars)] : []);
        const bad = texts.flatMap((t, i) => textProblems(t, c.short_url, i ? linkB : linkA, lm).map((x) => (i ? "B안 " : "") + x));
        return { to, texts, bad, inList: !!m, nm };
      });
      const texts = perTo.length ? perTo[0].texts : [];
      const bad = Array.from(new Set(perTo.flatMap((p) => p.bad)));
      const notInList = perTo.filter((p) => !p.inList).length;
      let note = "";
      if (!tests.length) note = "시험 번호가 없음";
      else if (bad.length) note = "문구 점검에 걸림: " + bad.join(", ");
      else if (!aligoOk) note = "알리고 연결 실패: " + (ping.err || JSON.stringify(ping.body || ping.status));
      else {
        const r = await relay({ messages: perTo.flatMap((p) => p.texts.map((t) => ({ to: p.to, text: t, title: titleFor(t, c, p.nm), sender: digits(c.sender) }))) });   // 11-29 시험 번호 이름(f88f124) + 굵은 제목 엔오건강연구소
        const failed = ((r.body && r.body.failed) || []).map(String);
        note = r.body && r.body.ok === true
          ? `시험 ${tests.length * texts.length - failed.length}통 보냄, 실패 ${failed.length}` + (failed.length ? ` (${(r.body.errors || []).join(" / ")})` : "") +
            (r.body.test ? " — 알리고 테스트 모드가 켜져 있어 실제로는 가지 않았습니다" : "") +
            (notInList ? ` — 시험 번호 ${notInList}개는 [명단]에 없어 '고객님'으로 보냄` : "")
          : "중계 오류: " + (r.err || JSON.stringify(r.body || r.status));
      }
      await sb.from("ad_campaigns").update({ status: "준비", test_note: `${ymdKST()} ${hmKST()} ${note}` }).eq("id", c.id);
      out.push({ id: c.id, test: note });
      continue;
    }

    // ---------- 진행 ----------
    if (!aligoOk) { out.push({ id: c.id, skip: "알리고 연결 실패" }); continue; }      // 다음 1분에 다시(아무도 꺼내지 않음)
    if (aligoTest) { await pause("알리고 테스트 모드가 켜져 있어 멈춤"); out.push({ id: c.id, paused: "test-mode" }); continue; }
    if (!(lmsLeft >= MIN_BALANCE)) { await pause(`알리고 잔여 부족(장문 ${lmsLeft}건)으로 멈춤`); out.push({ id: c.id, paused: "balance" }); continue; }

    const { data: rows, error: qErr } = await sb.rpc("ad_claim", { p_campaign: c.id, p_max: MAX_PER_CALL });
    if (qErr) { out.push({ id: c.id, error: qErr.message }); continue; }
    const list = (rows || []) as Row[];
    if (!list.length) { out.push({ id: c.id, sent: 0 }); continue; }

    const msgs: Row[] = []; let blocked = 0;
    for (const r of list) {
      const lm = !!c.link_base || !!c.from_crm, link = linkOf(c, r.code, r.arm, r.vars && r.vars.t);
      const text = buildText(bodyOf(c, r.arm), r.name, link, r.vars);
      const bad = textProblems(text, c.short_url, link, lm);
      if (bad.length || !/^010\d{8}$/.test(r.phone)) {
        await sb.rpc("ad_mark", { p_id: r.id, p_ok: false, p_result: "문구 점검: " + bad.join(", "), p_no_retry: true });
        blocked++; continue;
      }
      msgs.push({ id: r.id, to: r.phone, text, title: titleFor(text, c, r.name), sender: digits(c.sender) });
    }
    if (blocked) { await pause("문구 점검에 걸려 멈춤"); }
    if (!msgs.length) { out.push({ id: c.id, sent: 0, blocked }); continue; }

    const r = await relay({ messages: msgs.map(({ to, text, title, sender }) => ({ to, text, title, sender })) });
    let sent = 0, fail = 0;
    const errList = ((r.body && r.body.errors) || []) as unknown[];
    const failedSet = new Set(((r.body && r.body.failed) || []).map((x: unknown) => digits(x)));
    // 2026-12-09 알리고에 닿지 못한 실패뿐이면: 실패한 사람만 '대기'로 되돌리고(보낸 사람은 '보냄') 멈추지 않는다
    if (r.body && r.body.ok === true && failedSet.size && errList.length && errList.every((e) => NOT_SENT.test(String(e)))) {
      const why = errList.join(" / ");
      for (const m of msgs) {
        if (failedSet.has(m.to)) { await sb.rpc("ad_requeue", { p_id: m.id, p_result: why }); fail++; }
        else { await sb.rpc("ad_mark", { p_id: m.id, p_ok: true, p_result: "ok", p_no_retry: false }); sent++; }
      }
      const n = Number(c.net_fail_count || 0) + 1;
      if (n >= NET_RETRY_MAX) {
        await sb.from("ad_campaigns").update({ status: "멈춤", net_fail_count: 0, note: `알리고에 ${n}번 연달아 닿지 못해 멈춤(문자는 안 나감, 남은 분은 '대기'): ${why}` }).eq("id", c.id);
      } else {
        await sb.from("ad_campaigns").update({ net_fail_count: n, note: `${ymdKST()} ${hmKST()} 카페24→알리고 연결 실패, 1분마다 다시 보내는 중(${n}/${NET_RETRY_MAX}). 실패한 분은 문자를 받지 않았고 '대기'로 되돌림` }).eq("id", c.id);
      }
      out.push({ id: c.id, sent, requeued: fail, net_fail_count: n });
      continue;
    }
    if (!r.body || r.body.ok !== true) {
      // 중계가 받지 않았거나(403·500) 답을 못 받음. 답을 못 받은 경우는 일부가 갔을 수 있어 다시 보내지 않는다
      const refused = r.status === 403 || r.status === 500;
      for (const m of msgs) await sb.rpc("ad_mark", { p_id: m.id, p_ok: false, p_result: "중계 오류: " + (r.err || JSON.stringify(r.body || r.status)), p_no_retry: !refused });
      fail = msgs.length;
      await pause("중계 오류로 멈춤: " + (r.err || r.status));
    } else {
      const failed = new Set(((r.body.failed || []) as unknown[]).map((x) => digits(x)));
      const errs = ((r.body.errors || []) as unknown[]).join(" / ");
      for (const m of msgs) {
        const ok = !failed.has(m.to);
        await sb.rpc("ad_mark", { p_id: m.id, p_ok: ok, p_result: ok ? "ok" : errs, p_no_retry: false });
        ok ? sent++ : fail++;
      }
      if (fail === msgs.length) {
        // 한 번에 보낸 것이 모두 실패: 2통 이상이거나, 최근 3통이 연달아 실패면 멈춤(잔액·발신번호·IP 문제일 때 계속 실패하지 않게)
        const { data: last } = await sb.from("ad_recipients").select("status").eq("campaign_id", c.id).in("status", ["보냄", "실패"]).order("sent_at", { ascending: false }).limit(3);
        const streak = (last || []).length >= 3 && (last || []).every((x: Row) => x.status === "실패");
        if (msgs.length >= 2 || streak) await pause("문자가 연달아 실패해 멈춤: " + errs);
      }
    }
    if (sent && Number(c.net_fail_count || 0) > 0) {
      // 2026-12-09 다시 닿았으면 횟수를 지우고 알림 문구를 바꾼다
      await sb.from("ad_campaigns").update({ net_fail_count: 0, note: `${ymdKST()} ${hmKST()} 알리고 연결이 돌아와 다시 보내는 중` }).eq("id", c.id).eq("status", "진행");
    }
    out.push({ id: c.id, sent, fail, blocked });
  }
  return new Response(JSON.stringify({ at: `${ymdKST()} ${hmKST()}`, lms_left: lmsLeft, result: out }), { headers: { "Content-Type": "application/json" } });
});
