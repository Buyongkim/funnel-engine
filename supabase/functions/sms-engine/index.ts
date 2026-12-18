// =====================================================================
// Supabase Edge Function: sms-engine   (2026-10-19 4단계)
// 1분마다(pg_cron) 불려서, 시트(Apps Script)의 발송 규칙과 같은 규칙 + 승인 템플릿 v1으로
// "지금 보낼 문자"를 고른다.
//   mode = shadow : 보내지 않고 sms_outbox에 "보냈을 문자"만 기록 (시트가 실제로 보내는 것과 비교용)
//   mode = live   : 실제 발송(엔오건강 서버 중계 → 알리고) + 고객 문자기록(sms_log) 갱신
//   mode = off    : 아무것도 안 함
// 설치: Edge Functions → 새 함수 이름 sms-engine → 이 코드 → Verify JWT 끔
//       (실행은 x-cron-key 헤더가 sms_settings.cron_key와 같을 때만)
//       live 전에 Secrets에 RELAY_TOKEN(시트 Apps Script의 문자 연결 비밀번호와 같은 값) 등록 — 로터스가 직접
// =====================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SITE = "https://newhealth.kr";   // funnel-engine 복제본: 손님 링크는 newhealth.kr
const RELAY_SITE = "https://enohealth.co.kr";   // 문자 중계(알리고)는 로터스 사이트 그대로
const OPTOUT = "080-877-5649";
const OPTOUT_LINE = `엔오건강연구소 무료수신거부 ${OPTOUT}`;   // 2026-11-29 로터스 "엔오건강은 이제 잊어버려" (옛: 엔오건강 무료수신거부)   // 2026-11-01: 보내는 회사 이름 + 수신거부(광고 문자 법적 표기)
const PRICE = "9,000원";
const PRICE_HM = "23,000원";   // 2026-11-28 로터스: 혈맥 세트(단삼 이야기 무통장 신청, trial_pay_method에 '혈맥')
function priceOf(c: Row): string { return (/혈맥/.test(String(c.trial_pay_method || "")) || hmSet(c)) ? PRICE_HM : PRICE; }
const BUY_PATH = "/cheonhyeoldan-thanks/";
// 2026-11-01 로터스 "1단계를 모든 문자에": 머리말·제목을 '광고 프로그램 이름' → 회사 이름·상담사 이름으로.
//   → 2026-11-01 로터스 "광고 엔오건강이 아니고 고혈압 이중관리 비법으로 통일": 머리말·제목 = 고혈압 이중관리 비법.
//   광고 문자의 보내는 회사 이름(법적 표기)은 맨 아래 수신거부 줄에 '엔오건강'으로. 옛 머리말 [고혈압이중케어비법]
// 2026-11-29 로터스: "문자의 첫 마디가 (광고)[김윤]으로 나가게" — 머리말·제목 = 김윤
const BRAND = "엔오건강연구소장 김윤";   // 2026-11-30 로터스 "자동 문자 머리말은 엔오건강연구소장 김윤이 맞다" (본문 속 이름·문의 줄만 김윤)
// 2026-12-05 로터스 "머리말 다 똑같이": 혈맥 운세와 같은 형식 (광고)엔오건강연구소장 김윤 드림 · 안내 문자는 (광고) 없이. 옛 (광고)[엔오건강연구소장 김윤]
const AD_HEAD = `(광고)${BRAND} 드림`;
const HEAD = `${BRAND} 드림`;
const SENDER_TEL = "010-9759-8289";   // 문자가 나가는 대표번호(알리고 발신번호)
const TRIAL_LINE = "편지 속 3일 체험은 선착순 300분입니다.";   // 선착순 300분: 사실 확인(로터스 2026-10-25)
const GAS_URL = "";   // 복제본: 팀 구글시트로 보내지 않음
// 2026-11-01: "☎ 상담원과 바로 통화(4줄)" → 담당 상담사 이름 한 줄(스크롤 없이 한 화면, 로터스). 번호는 눌러서 바로 연결됨
function callTxt(c: Row): string {
  const tm = String(c.tm || "").trim();
  return tm ? "문의" : "문의";   // 2026-11-30 로터스 "김윤으로 통일·문의 010-… (김윤)" (옛: ☎ 김윤)
}
// 2026-12-12 로터스 "네, 고쳐 줘": 편지 문자 1~7일차 = DD 편지(/dd1/~/dd7/), 3고는 DD6과 겹쳐 순서에서 뺌 → d2 다음 날 바로 d3(쉬는 날 없음)
//   되돌리기 = 보관/sms-engine_2026-12-12_before_no-3go.ts 다시 배포 (옛: ["d0","d1","d2","3go","d3",…], 2026-10-26 3고를 d2와 d3 사이에)
const LEAD_KEYS = ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7"];
const TRIAL_KEYS = ["t1", "t2", "t3"];
const PAYWAIT_KEYS = ["acct", "help", "refund"];
const CARE_DAYS: Record<string, number> = { b1: 1, b2: 3, b3: 7, b4: 10, b5: 16, b6: 24, b7: 30 };
const DAY = 86400000;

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

// ---------- 한국 시간 도우미 (시트의 ymd·daysSince·hourKST·sentToday와 같은 뜻) ----------
function kst(d: Date) { return new Date(d.getTime() + 9 * 3600000); }
function ymd(d: Date) { return kst(d).toISOString().slice(0, 10); }
function md(d: Date) { const k = kst(d); return `${k.getUTCMonth() + 1}/${k.getUTCDate()}`; }
function hourKST(d = new Date()) { return kst(d).getUTCHours(); }
function daysSince(v: string | null): number {
  if (!v) return -1;
  const d = new Date(v); if (isNaN(d.getTime())) return -1;
  return Math.round((Date.parse(ymd(new Date())) - Date.parse(ymd(d))) / DAY);
}
/* 2026-11-02 (로터스, 다른 세션 c3276af에서 합침): 체험 문자 t1은 "발송 다음 평일"(= 도착 예상일)에. 금요일 발송 → 월요일, 토요일 발송 → 월요일.
   돌려주는 값 = 도착 예상일을 1일째로 센 오늘의 체험 날짜(도착 전이면 0 이하). t2·t3는 그다음 날부터 이어서 */
function trialDay(v: string | null): number {
  if (!v) return -1;
  const d = new Date(v); if (isNaN(d.getTime())) return -1;
  const wd = kst(d).getUTCDay();                 // 0 일 · 5 금 · 6 토 (한국 시간)
  const toArrive = wd === 5 ? 3 : wd === 6 ? 2 : 1;   // 발송일에서 도착 예상일까지 며칠
  return daysSince(v) - toArrive + 1;
}
// 2026-12-05 로터스 "네, 날짜 맞춰 주세요": 택배 실제 도착에 맞춰 손님별 1일차를 정함 — customers.check_extra.trial_day1 = 'YYYY-MM-DD'(한국 날짜).
//   있으면 그날 = 1일차(주말도 됨), 없으면 예전 trialDay(발송 표시 다음 평일)
function trialDayOf(c: Row): number {
  const d = String(((c.check_extra || {}) as Row).trial_day1 || "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return daysSince(d + "T12:00:00+09:00") + 1;
  return trialDay(c.trial_shipped_at);
}
/* 2026-12-05 로터스 "네, 만들어 주세요": 한진 배송조회 화면에서 '배송완료'를 읽어 1일차를 저절로 잡음.
   · 대상: 혈맥 세트 체험 발송 손님 중 송장(trial_tracking_no)이 있고 아직 도착 기록(check_extra.delivered_at)이 없는 분(발송 10일 안).
   · 9시 첫 회차와 매시 0분·30분(8~20시)에 조회. 배송완료 → delivered_at 기록, 체험 편지(ht1~)를 아직 안 받았고 1일차가 비어 있으면 trial_day1 = 도착 다음 날.
   · 기다림: 송장이 있는데 도착 기록이 없으면 발송 표시 뒤 3일째까지는 편지를 미룸. 4일째에도 없으면 그날을 1일차로 넣고 로터스 텔레그램(개인 방)에 알림.
   · 한진이 화면을 바꿔 못 읽어도 위 4일째 규칙으로 편지는 이어짐. 되돌리기 = 보관/sms-engine_2026-12-05_before_hanjin.ts */
const HJ_URL = "https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2=";
const HJ_WAIT_DAYS = 4;
async function hanjinDone(no: string): Promise<{ at: string | null; ok: boolean }> {
  try {
    const r = await fetch(HJ_URL + no, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return { at: null, ok: false };
    const h = await r.text();
    if (!h.includes(no)) return { at: null, ok: false };   // 송장 화면이 아님 = 화면이 바뀜
    const s = h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
    const m = s.match(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})[^0-9]{0,60}?배송완료/);
    return { at: m ? `${m[1]}T${m[2]}:00+09:00` : null, ok: !!m || /집하|배송출발|이동중|도착/.test(s) };
  } catch (_) { return { at: null, ok: false }; }
}
const nextYmd = (d: string) => new Date(Date.parse(d + "T00:00:00Z") + DAY).toISOString().slice(0, 10);
const maskName = (n: unknown) => { const s = String(n || "").trim(); return s.length <= 1 ? s : s.length === 2 ? s[0] + "*" : s[0] + "*".repeat(s.length - 2) + s[s.length - 1]; };
async function tgOwner(text: string) {   // 로터스 개인 방(편지 읽기 보고와 같은 방). 상담사 알림방에는 안 보냄
  const tk = Deno.env.get("TELEGRAM_BOT_TOKEN"), ch = Deno.env.get("TELEGRAM_OWNER_CHAT_ID");
  if (!tk || !ch) return;
  await fetch(`https://api.telegram.org/bot${tk}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: ch, text }) }).catch(() => {});
}
// 도착 기다리는 중인가(송장 있음 · 도착 기록·1일차 없음 · 체험 편지 아직 없음 · 발송 3일째까지)
function hjWaiting(c: Row, done: string[]): boolean {
  const x = (c.check_extra || {}) as Row;
  if (x.trial_day1 || x.delivered_at || digits(c.trial_tracking_no).length < 10) return false;
  if (HM_TRIAL_KEYS.some((k) => done.includes(k))) return false;
  const d = daysSince(c.trial_shipped_at);
  return d >= 0 && d < HJ_WAIT_DAYS;
}
function sentKeys(log: string): string[] { return String(log || "").split(/[\s,]+/).map((x) => x.split("@")[0]).filter(Boolean); }
function sentTodayIn(log: string) { return String(log || "").indexOf("@" + md(new Date())) > -1; }
const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
/* 2026-10-20 (로터스): 고객에게 보이는 점수는 높을수록 좋게 = 100 − 체크 점수(DB에는 원래 점수 그대로).
   단계(옛): 64점 이상 양호 · 33~63 주의 · 32 이하 우려
   2026-12-10 (로터스): 4단계로 — 90점 이상 양호 · 60~89 주의 · 43~59 경계 · 42 이하 심각 (혈관체크 판정 페이지와 같음) */
const shown = (v: number) => Math.max(5, Math.min(100, 100 - Math.round(Number(v))));   // 최소 5점(로터스 10/20)
const stage = (v: number) => (shown(v) <= 42 ? "심각" : shown(v) <= 59 ? "경계" : shown(v) <= 89 ? "주의" : "양호");
const level = stage;

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

function trialApplied(c: Row) { return !!(String(c.trial_status || "").trim() || c.trial_applied_at); }
function checked(c: Row) { return c.check_status === "완료"; }
// 2026-12-05 로터스 "맥압으로 들어와도 상담사 편지로": 맥압 랜딩에서 두 혈압 수치를 적고 연락처를 남긴 분은 18문항 없이 풀이로 가므로 '완료'가 안 찍힘 →
//   편지 문자(d0~d7)는 체크 완료와 같게 보냄. 이 시각 뒤에 들어온 분만(그 전 맥압 손님 3명에게 갑자기 나가지 않게). 되돌리기 = 보관/sms-engine_2026-12-05_before_maekap-letters.ts
const MK_LETTER_FROM = "2026-12-05T09:00:00Z";
function mkNums(c: Row): Row | null {
  if (String(c.check_page || "") !== "maekap" || String(c.received_at || "") < MK_LETTER_FROM) return null;
  const m = ((c.check_extra || {}) as Row).maekap as Row | undefined;
  return m && Number(m.s) > 0 && Number(m.d) > 0 ? m : null;
}
// 2026-12-09 로터스 "1번으로 고쳐 줘": 12-08 맥압 v79부터 손님은 수치를 적지 않고 퀴즈(check_extra.mk_gen·mk_quiz)만 풀어 mkNums가 비어
//   61명이 문자를 하나도 못 받았음 → 퀴즈 손님도 편지 손님으로: 다음 날 아침 9시 첫 편지(d0), 그 뒤 하루 한 통. mk0(수치 문구)은 보내지 않음.
//   되돌리기 = 보관/sms-engine_2026-12-09_before_maekap-quiz-letters.ts
const MK_QUIZ_FROM = "2026-12-07T15:00:00Z";   // 12-08 0시(한국)부터 들어온 분
// 2026-12-09 로터스: 첫날 편지(care-d0)가 맥압 풀이와 겹쳐 새 첫 편지를 만들 때까지 멈춤 → true로 바꾸면 다시 나감
const MK_QUIZ_ON = false;
function mkQuiz(c: Row): boolean {
  if (!MK_QUIZ_ON) return false;
  if (String(c.check_page || "") !== "maekap" || String(c.received_at || "") < MK_QUIZ_FROM || mkNums(c)) return false;
  const x = (c.check_extra || {}) as Row;
  return x.mk_gen === true || !!x.mk_quiz;
}
// 2026-12-09 로터스 "D0S": 수치 없이 들어온 맥압 손님(12-08~) — 들어오고 1시간 뒤(9~21시) 판정 랜딩 문자 d0s.
//   판정함(check_extra.maekap.src='d0s') → d0 건너뛰고 다음 날 d1부터 · 판정 안 함 → 다음 날 9시 원래 d0 · 혈관체크 완료 → 원래 규칙(점수 d0 바로).
//   mk0(혈관체크 권유)은 보내지 않음. 이 시각 전에 들어온 분(기다리던 62명)은 다음 9시 회차에. 되돌리기 = D0S_ON false 또는 보관/sms-engine_2026-12-09_before_d0s.ts
const D0S_ON = true;    // 2026-12-09 로터스 "D0S 문자 문구 승인, 판정 랜딩도 공개해"
const D0S_START = "2026-12-09T12:22:00Z";   // 배포할 때 그 시각으로 바꿈
const D0S_PATH = "/maekap-judge/";          // 판정 랜딩 주소(로터스와 정함)
// v89 2026-12-13: 맥압 손님 첫 편지도 DD0(mkdd0, 아래 발송부)
// 2026-12-13 로터스 "네, 만들어"(docs/혈관체크_결과뒤_새맵_원고_2026-12-12.md): 혈관체크(/bloodcheck/·/bloodcheck2/) 손님의 첫 문자 = DD0
//   [자동 문자] 'dd0' 단계 문구·주소(/dd0/)로, 기록은 그대로 d0(다음 날 d1부터 같음).
//   때: 결과 뒤 [모든 편지 먼저 보러가기]로 /dd0/을 열면(page_events dd0 open) 바로 · 아니면 들어오고 1시간 뒤. 밤 9시~아침 9시는 9시에.
//   1시간 안에 체험을 신청하면 단계 3이라 안 나감. 이 손님은 tview(체험 페이지 10분 문자)도 안 받음(DD0이 대신).
//   되돌리기 = DD0_ON false 또는 보관/sms-engine_2026-12-13_before_dd0.ts
const DD0_ON = true;
const DD0_START = "2026-12-12T23:57:00Z";   // 배포할 때 그 시각으로 바꿈
// v91 2026-12-13 로터스 승인: 체험 페이지를 보고 신청 안 한 손님 편지 문자 첫 줄. 되돌리기 = 보관/sms-engine_2026-12-13_before_tview-dd_hesitate.ts
const HESITATE_LINES = "체험 안내까지 보시고 망설이셨지요.\n오늘 편지가 그 망설임에 답해 드립니다.";
let DD0_OPEN = new Set<string>();           // /dd0/을 연 손님 고객번호(이번 회차에 읽음)
function ddLead(c: Row): boolean {
  return DD0_ON && checked(c) && !isHm(c) && String(c.check_page || "") === "bloodcheck" && Date.parse(String(c.received_at || "")) >= Date.parse(DD0_START);   // DB 시각은 "…04:36:04+00"(T 없음)이라 글자 비교 대신 시각 비교
}
const mkJudged = (c: Row) => { const m = mkNums(c); return !!m && m.src === "d0s"; };
function mkD0S(c: Row): boolean {
  if (!D0S_ON || checked(c)) return false;
  if (String(c.check_page || "") !== "maekap" || String(c.received_at || "") < MK_QUIZ_FROM) return false;
  return !mkNums(c) || mkJudged(c);
}
const mkAny = (c: Row) => !!mkNums(c) || mkQuiz(c) || mkD0S(c);
// 2026-12-11 로터스 "신규 등록시 단계를 수정하게 하자"·"네, 잠재로 시작": CRM에서 '2 잠재'로 등록(customers.start_stage='잠재')한 분 —
//   혈관체크를 안 해도 편지 손님. 체크 권유(chk·chk2·chk3) 없이 다음 날(또는 바꾼 뒤 첫) 아침 9시 d0, 그 뒤 하루 한 통. 체크하시면 그때부터 점수 편지와 같음.
//   되돌리기 = 보관/sms-engine_2026-12-11_before_start-stage.ts
const MANUAL_D0_LINE = "{이름} 님께 첫 편지를 보내 드립니다.";   // d0 문구의 '1분 혈관건강 체크 결과를 보내 드립니다.' 대신 — 2026-12-11 로터스 "네, 승인"
const MANUAL_D0_BTN = "▼ 혈압이 오르는 두 가지 원인, 답 알아보기";    // d0 문구의 '▼ 혈관건강 체크 결과 알아보기' 대신
const MANUAL_D0_GUIDE = "혈압이 왜 오르는지, 오늘부터 무엇을 하시면 되는지\n첫 편지에 적어 두었습니다.";  // d0 {결과안내}('○○ 님이 무엇부터 챙기시면 좋은지…') 대신, {이름} = 손님 이름
const manualWait = () => [MANUAL_D0_LINE, MANUAL_D0_BTN, MANUAL_D0_GUIDE].some((x) => x.startsWith("__"));
const manualLead = (c: Row) => !checked(c) && String(c.start_stage || "") === "잠재";
function letterReady(c: Row) { return checked(c) || mkAny(c) || manualLead(c) || directLead(c); }

function chkDue(c: Row, done: string[]) {
  if (checked(c) || trialApplied(c) || c.trial_paid === true || manualLead(c)) return false;
  if (c.consent !== true) return false;
  if (done.includes("chk") || done.includes("d0")) return false;
  const at = c.received_at ? Date.parse(c.received_at) : NaN; if (isNaN(at)) return false;
  const age = Date.now() - at;
  return age >= 10 * 60000 && age <= DAY;
}

/* ---------- 2026-11-26 몸세 여정 (로터스 승인: docs/몸세_짧은문자_편지_안_2026-11-26.md) ----------
   대상: customers.momse 가 있고 혈관체크·체험을 아직 안 한 손님(체크 결과 코드 없음). D0~D7과 섞이지 않음.
   mz0 신청 직후 · mz1~mz5 아침 9시 하루 한 통(밀리면 다음 날 이어서) · mz7 7일째 혈관체크로 잇기
   체크하거나 체험을 신청하면 멈춤. 문구 = 승인안 그대로. 편지 = /momse-letter/?l=편지코드&d=날 */
const MZ_HEAD = "(광고)엔오건강연구소장 김윤 드림";   // 2026-12-05 머리말 통일(옛 (광고)[엔오건강연구소장 김윤])
//   // 2026-11-29 (옛 (광고)[혈관경보_엔오건강])
const MZ_OPTOUT = "엔오건강연구소 무료수신거부 080-877-5649";   // 2026-11-29 로터스 "엔오건강연구소 무료수신거부로"
const MZ_DAYS = ["", "첫째", "둘째", "셋째", "넷째", "마지막"];
/* 2026-11-26 v2 다섯 몸세 점수(docs/몸세_점수화_전략_한장_2026-11-26.md): 날마다 점수가 낮은 몸세부터 하나씩 (같으면 혈맥·마디·기력·머리·잠 순)
   momse.scores 가 없으면(예전 기록) 별×20, 그것도 없으면 가장 약한 몸세를 맨 앞으로 */
const MZ_GWS = ["혈맥", "마디", "기력", "머리", "잠"];
const MZ_TIP: Record<string, string> = {
  혈맥: "눈 뜨고 바로 일어나지 마시고, 누운 채로 손발을 쥐었다 폈다 열 번.",
  마디: "일어서기 전, 앉은 채로 무릎을 폈다 굽혔다 열 번.",
  기력: "저녁에 다리를 베개 위에 올리고 15분 쉬어 주세요.",
  머리: "일어나면 물 한 잔, 오전에 해를 보며 10분 걷기.",
  잠: "잠들기 한 시간 전, 텔레비전과 휴대폰 끄기.",
};
function mzScores(c: Row): Record<string, number> {
  const m = c.momse || {};
  if (m.scores && typeof m.scores === "object") {
    const o: Record<string, number> = {};
    for (const g of MZ_GWS) o[g] = Number(m.scores[g] ?? 100);
    return o;
  }
  const o: Record<string, number> = {};
  for (const g of MZ_GWS) o[g] = m.stars && m.stars[g] != null ? Number(m.stars[g]) * 20 : 100;
  if (!m.stars && MZ_GWS.includes(String(m.weakest))) o[String(m.weakest)] = 5;
  return o;
}
function mzOrder(c: Row): string[] {
  const sc = mzScores(c);
  return MZ_GWS.slice().sort((a, b) => (sc[a] - sc[b]) || (MZ_GWS.indexOf(a) - MZ_GWS.indexOf(b)));
}
function momseKey(c: Row, daily: boolean, done: string[], sentToday: boolean): string | null {
  const m = c.momse || {};
  if (!m.lcode || !m.signed_up_at || checked(c) || trialApplied(c) || c.trial_paid === true) return null;
  if (c.consent !== true || digits(c.phone).length < 10) return null;
  if (!done.includes("mz0")) return "mz0";
  if (!daily || sentToday) return null;
  const n = daysSince(m.signed_up_at); if (n < 1) return null;
  for (let d = 1; d <= 5; d++) if (!done.includes("mz" + d)) return n >= d ? "mz" + d : null;
  if (!done.includes("mz7") && n >= 7) return "mz7";
  return null;
}
function momseText(key: string, c: Row): string {
  const nm = c.name ? `${String(c.name).trim()}님` : "고객님", m = c.momse || {};
  const sc = mzScores(c), ord = mzOrder(c);
  const letter = (d: number) => `${SITE}/momse-letter/?l=${m.lcode}&d=${d}`;
  let body: string[];
  if (key === "mz0") {
    body = [`${nm}, 몸세 챙기는 법을 신청해 주셔서 고맙습니다.`, `${nm}의 2027 다섯 몸세 점수를 한 장으로 정리해 두었습니다.`,
      `내일부터 점수가 낮은 '${ord[0]}' 몸세부터 하루 하나씩 보내 드립니다.`, "▶ 나의 몸세 한 장 보기", letter(0)];
  } else if (key === "mz7") {
    body = [`${nm}, 몸세 편지를 끝까지 읽어 주셔서 고맙습니다.`, `${ord[0]} 몸세를 챙기다 보면, 내 혈관은 지금 어떤지 궁금해집니다.`,
      "1분 혈관체크로 혈류와 혈관을 점수로 보여 드립니다.", "▶ 1분 혈관체크", `${SITE}/bloodcheck/?lid=${c.customer_no}`];
  } else {
    const d = Number(key.slice(2)), g = ord[d - 1] || "혈맥", good = sc[g] >= 64;
    body = [`${nm}, 오늘은 ${g} 몸세(${sc[g]}점) ${good ? "지키는" : "챙기는"} 날입니다.`, MZ_TIP[g]];
    if (d === 5) body.push("닷새 동안 챙기신 것을 한 장으로 정리했습니다.");
    body.push("▶ 큰 글씨로 보기", letter(d));
  }
  return [MZ_HEAD, ...body, MZ_OPTOUT].join("\n");
}

function careKey(n: number, done: string[], rep: boolean, adOk: boolean) {
  const keys = rep ? ["b1"] : ["b1", "b2", "b3", "b4", "b5", "b6", "b7"];
  for (const k of keys) {
    const d = CARE_DAYS[k];
    if (done.includes(k) || n < d) continue;
    if (n > d + 2) continue;
    if (k === "b6" && !adOk) continue;
    return k;
  }
  return null;
}

/* 2026-10-26 로터스: 고객 행동 단계가 바뀌면 지금 단계 문자만 보낸다(지나온 단계 문자는 멈춤).
   1 리드(체크 전) · 2 체크 완료 · 3 체험 신청 · 4 입금 · 5 체험 발송 · 6 구매 확정 · 7 구매 발송 — 가장 앞선 단계 하나 */
function stageOf(c: Row): number {
  if (c.purchase_shipped_at) return 7;
  if (c.purchase_confirmed_at) return 6;
  if (c.trial_paid === true) return c.trial_shipped === true ? 5 : 4;
  if (trialApplied(c)) return 3;
  if (letterReady(c)) return 2;   // 2026-12-05 맥압 수치 손님도 체크 완료와 같은 단계
  return 1;
}

// 2026-11-29 로터스: CRM [자동 문자] — 여정 6개(hm 혈맥 운세 · bank 무통장 · trial 체험 중 · buy 구매 · consult 상담 · dormant 휴면)
//   표 auto_steps: builtin = 엔진 기본 단계(끄면 건너뜀, body를 적으면 그 문구로) · 나머지 = CRM에서 넣은 단계(켬일 때만)
//   추가 단계: 여정 기준점부터 day일째(상담은 시간), 아직 안 받은 '켬' 단계 중 첫 단계, 하루 한 통(0일차는 바로)
//   휴면: auto_journeys.settings {who:[checked|trial_nobuy|buy_norebuy], days} — 마지막 활동 뒤 days일이 지나면 그날 = 0일차
//   (sql/2026-11-29_auto_steps.sql · sql/2026-11-29_auto_journeys.sql)
const HM_PAGE = "hyeolmaek-2027";
function isHm(c: Row) { return String(c.check_page || "") === HM_PAGE; }
// v97 2026-12-15 로터스 "따로 잡히게 해": 바로 체험(/hm-direct/) 문자 링크로 들어온 손님(check_page 'hm-direct') — 체험 신청 전에는 자동 문자 없음
//   (맥압 판정·체크 권유·편지·tview·휴면 모두 안 보냄). 신청하면 단계 3부터 원래대로(acct…). 되돌리기 = 보관/sms-engine_2026-12-15_v96_before_hm-direct-lead.ts
function isDirect(c: Row) { return String(c.check_page || "") === "hm-direct"; }
//   혈관체크까지 마치면(checked) 그때부터 혈관체크 손님과 같은 편지.
// v100 2026-12-16 로터스 "다 똑같이 문자는 자동 문자가 다 가야 돼": 바로 체험 손님도 편지 손님 — 들어온 다음 날 아침 9시 첫 편지(DD0 문자 'hdd0'),
//   그 뒤 하루 한 통 DD1~DD7(혈관체크·맥압 손님과 같음). 체크 권유(chk) 없음. 혈관체크를 마치면 점수 편지와 같음.
//   'hdd0'이 [자동 문자]에서 '켬'이 될 때까지는 기다림(첫 문구 승인 전). 되돌리기 = 보관/sms-engine_2026-12-16_v99server_before_hm-direct-dd.ts
const directQuiet = (_c: Row) => false;
const directLead = (c: Row) => isDirect(c) && !checked(c);
let HDD0_ON = false;
// v101 2026-12-16 로터스 "반씩 나눠 비교"(docs/문구초안_체험편지3편_자동문자_AB_v1_2026-12-16.md): 체험을 보고 신청 안 한 편지 손님(유입 상관없이)
//   A(손님 id 끝자리 짝수) = DD0 → 체험 편지 1·2·3편(tl1·tl2·tl3) → DD1·DD4·DD5·DD6·DD7 (DD2·DD3 뺌)
//   B(홀수) = DD0~DD7 그대로 → 그 뒤 tl1·tl2·tl3
//   TL_START 뒤에 체험을 본 손님만(그 전 손님은 옛 순서 그대로). tl1~3이 [자동 문자]에서 모두 '켬'일 때만.
//   되돌리기 = TL_ON false 또는 보관/sms-engine_2026-12-16_v100server_before_trial-letters-ab.ts
const TL_START = "2026-12-16T08:00:00Z";   // 배포 무렵(한국 17시)
const TL_KEYS = ["tl1", "tl2", "tl3"];
let TL_ON = false;
const tlArmA = (c: Row) => parseInt(String(c.id || "").replace(/[^0-9a-f]/gi, "").slice(-1) || "1", 16) % 2 === 0;
function leadSeq(c: Row): string[] {
  const tv = TL_ON && !!c.trial_checked_at && Date.parse(String(c.trial_checked_at)) >= Date.parse(TL_START) && stageOf(c) === 2;
  // v102 2026-12-16 로터스 "② 세 편 자동": TL_START 전에 체험을 보고 신청 안 한 손님(비교 밖) = B처럼 DD7 다음 날부터 tl1·tl2·tl3.
  //   되돌리기 = 보관/sms-engine_2026-12-16_v101server_before_trial-letters-old.ts
  const old = TL_ON && !!c.trial_checked_at && stageOf(c) === 2;
  if (!tv) return old ? [...LEAD_KEYS, ...TL_KEYS] : LEAD_KEYS;
  return tlArmA(c) ? ["d0", ...TL_KEYS, "d1", "d4", "d5", "d6", "d7"] : [...LEAD_KEYS, ...TL_KEYS];
}
// v99 2026-12-15 로터스 "30초 넘게 읽은 사람을 체험봄으로, 체험 이어보기 문자가 가게" (첫 줄 고친 문구·오늘 8명 "네, 둘 다 해"):
//   /hm-direct/에서 30초 넘게 읽으면 log_page_event가 손님을 만들고 trial_checked_at + check_extra {hmd_cc: 명단 코드, tview_page:'hm-direct'}를 남김.
//   그 손님(신청 전)은 체크 안 했어도 tview 1통 — 링크는 받은 문자와 같은 /hm-direct/?c=코드. 편지·휴면 등은 그대로 안 보냄(directQuiet).
//   되돌리기 = 보관/sms-engine_2026-12-15_v98server_before_hm-direct-tview.ts
const directCC = (c: Row) => { const x = (c.check_extra || {}) as Row; const v = String(x.hmd_cc || ""); return /^[A-Za-z0-9]{8}$/.test(v) ? v : ""; };
const directView = (c: Row) => String(((c.check_extra || {}) as Row).tview_page || "") === "hm-direct" && !!directCC(c);
const DIRECT_TVIEW = "고혈압은 혈류와 혈관, 두 곳이 함께 손상되는 문제입니다. 방금 읽으신 혈맥 세트 5일 체험, 주소만 남기시면 바로 보내 드립니다.";
/* 2026-12-07 로터스 "운세 손님도 체험 안 하면 상담사 편지가 가게" (A안 승인, docs/운세손님_상담사편지_계획_2026-12-07.md):
   sms_settings.hm_letter = 'live'이면 운세 손님(체험 신청 전)은 0일차 운세 결과 문자(hm0)만, 1일차 아침 9시부터
   상담사 편지 d0→d1→d2→3고→d3…d7 하루 한 통(맥압 손님과 같은 모양). 운세 편지를 받는 중이던 분도 켠 다음 회차부터 남은 hm 대신 d0부터.
   'off'(기본)면 예전 그대로 hm0~hm7. 되돌리기 = update sms_settings set hm_letter='off' (코드 = 보관/sms-engine_2026-12-07_before_hm-letters.ts) */
let HM_LETTER = false;
function hmLeadKey(c: Row, daily: boolean, done: string[], sentToday: boolean): string | null {
  if (c.sms_stopped === true || c.consent !== true || !c.result_code || digits(c.phone).length < 10) return null;
  if (!daily || sentToday || daysSince(c.received_at) < 1) return null;
  return LEAD_KEYS.find((k) => !done.includes(k)) || null;
}
function stepKey(c: Row, steps: Row[], anchor: string | null, done: string[], sentToday: boolean, unit = "day"): string | null {
  if (c.sms_stopped === true || c.consent !== true || !c.result_code || digits(c.phone).length < 10 || !anchor) return null;
  const k = unit === "hour" ? Math.floor((Date.now() - Date.parse(anchor)) / 3600000) : daysSince(anchor);
  if (k < 0 || isNaN(k)) return null;
  const s = steps.filter((x) => x.status === "켬" && !x.hidden && !x.builtin && Number(x.day) <= k && !done.includes(String(x.key)))
    .sort((a, b) => Number(a.day) - Number(b.day))[0];
  if (!s) return null;
  if (unit === "hour" || Number(s.day) === 0) return String(s.key);   // 0일차·상담(시간)은 바로
  if (sentToday || hourKST() < Number(s.send_hour || 9)) return null;
  return String(s.key);
}
function lastActivity(c: Row): string | null {
  const ts = [c.received_at, c.trial_applied_at, c.trial_shipped_at, c.purchase_confirmed_at, c.purchase_shipped_at, c.recheck_at, c.consult_requested_at]
    .map((v) => (v ? Date.parse(v) : NaN)).filter((v) => !isNaN(v));
  return ts.length ? new Date(Math.max(...ts)).toISOString() : null;
}
function dormantAnchor(c: Row, st: Row): string | null {
  const who: string[] = Array.isArray(st && st.who) ? st.who : [], days = Number(st && st.days) || 0;
  if (!who.length || days < 1) return null;
  if (c.consult_requested_at && (!c.consult_done_at || Date.parse(c.consult_done_at) < Date.parse(c.consult_requested_at))) return null;
  const tr = trialApplied(c), buy = !!(c.purchase_confirmed_at || c.purchase_shipped_at);
  const ok = (who.includes("checked") && checked(c) && !tr && !buy) || (who.includes("trial_nobuy") && tr && !buy) || (who.includes("buy_norebuy") && buy);
  const last = lastActivity(c); if (!ok || !last) return null;
  const a = Date.parse(last) + days * DAY; return a <= Date.now() ? new Date(a).toISOString() : null;
}
// 2026-11-29 로터스 승인: 혈맥 세트 0일차 문자(hmpay) — 입금·결제 확인 때 바로. 택배는 평일만·공휴일도 안 보냄,
//   평일 낮 12시 전 확인 = 그날 발송, 그 밖 = 다음 평일. 도착 = 발송 다음 평일. 말: 오늘·내일·모레, 그보다 뒤면 요일
//   공휴일(평일에 걸린 날): 천문연·KB Think·KHolidayz 대조(docs/혈맥세트_0일차_문자_초안_2026-11-29.md)
const SHIP_OFF = new Set(["2026-12-25", "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-01", "2027-05-03", "2027-05-05", "2027-05-13",
  "2027-07-19", "2027-08-16", "2027-09-14", "2027-09-15", "2027-09-16", "2027-10-04", "2027-10-11", "2027-12-27"]);
function shipDay(ms: number) { const k = kst(new Date(ms)), w = k.getUTCDay(); return w !== 0 && w !== 6 && !SHIP_OFF.has(k.toISOString().slice(0, 10)); }
function dayNo(ms: number) { return Math.floor((ms + 9 * 3600000) / DAY); }
export function shipWords(now = Date.now()): { ship: string; arrive: string } {
  let s = now; if (!(shipDay(now) && hourKST(new Date(now)) < 12)) { s = now + DAY; while (!shipDay(s)) s += DAY; }
  let a = s + DAY; while (!shipDay(a)) a += DAY;
  const word = (ms: number, e: string) => { const n = dayNo(ms) - dayNo(now); return n === 0 ? "오늘" : n === 1 ? "내일" : (n === 2 && shipDay(now + DAY)) ? "모레" : "일월화수목금토".charAt(kst(new Date(ms)).getUTCDay()) + "요일" + e; };
  return { ship: word(s, "에"), arrive: word(a, "") };
}
function hmSet(c: Row) { const t = String(c.trial_product || "").replace(/\s/g, ""); return /엔오/.test(t) && /천/.test(t); }   // 2026-12-02 로터스: 1FOby 체험분 '엔오20+천10'(옛 세트 '엔오20+천5'도 같은 세트로) = 혈맥 세트
function hmPay(c: Row) { return isHm(c) || /혈맥/.test(String(c.trial_pay_method || "")) || hmSet(c); }
/* 2026-12-02 로터스 승인: 혈맥 체험 문자 1~5일차(ht1~ht5 → /hm-t1/~/hm-t5/) — [자동 문자] 체험 중 여정의 기본 단계.
   하나라도 '켬'이면 혈맥 세트 손님은 체험 발송 뒤 옛 t0·t1~t3(/care-t/) 대신 이것만 받음. 모두 끄면 예전 그대로.
   1일차 = 도착 예상일(trialDay: 발송 다음 평일), 그 뒤 날마다(주말 포함) 그날 것 한 통, 9시 회차.
   편지가 '사흘째'·'마지막 날'처럼 날짜에 묶여 있어 지난 날 것은 늦게 보내지 않음. 끈 단계는 그날 문자 없음 */
const HM_TRIAL_KEYS = ["ht1", "ht2", "ht3", "ht4", "ht5"];
function hmTrialOn(STEP: Record<string, Row>) { return HM_TRIAL_KEYS.some((k) => STEP[k] && STEP[k].status === "켬" && !STEP[k].hidden); }
function hmTrialKey(c: Row, STEP: Record<string, Row>, done: string[], daily: boolean, sentToday: boolean): string | null {
  if (c.sms_stopped === true || !c.result_code || digits(c.phone).length < 10 || !daily || sentToday) return null;
  if (hjWaiting(c, done)) return null;   // 2026-12-05 한진 도착 기다리는 중
  const n = trialDayOf(c); if (n < 1 || n > HM_TRIAL_KEYS.length) return null;
  const k = HM_TRIAL_KEYS[n - 1], s = STEP[k];
  return s && s.status === "켬" && !s.hidden && !done.includes(k) && String(s.body || "").trim() && s.page_url ? k : null;   // 엔진 기본 문구가 없으니 문구·주소가 비면 안 보냄
}
async function customText(c: Row, s: Row, tel: string): Promise<string | null> {
  const nm = String(c.name || "").trim();
  let t = String(s.body).replace(/\r/g, "").split("{이름}님").join(nm ? `${nm}님` : "고객님").split("{이름}").join(nm || "고객");
  if (manualLead(c) && /체크 결과/.test(t)) {   // 2026-12-11 '2 잠재' 등록 손님(체크 안 함): 체크 결과를 보낸다는 줄만 바꿈, 승인 전엔 안 보냄
    if (manualWait()) return null;
    t = t.split("1분 혈관건강 체크 결과를 보내 드립니다.").join(MANUAL_D0_LINE.split("{이름}").join(nm || "고객")).split("▼ 혈관건강 체크 결과 알아보기").join(MANUAL_D0_BTN);
    if (/체크 결과/.test(t)) return null;   // 문구가 바뀌어 못 찾으면 보내지 않음
  }
  if (/\{(확인말|발송일|도착일)\}/.test(t)) {   // 2026-11-29 hmpay
    if (c.trial_shipped === true) {   // 2026-12-05 로터스 "네, 진행해 주세요": 이미 발송된 손님 = 같은 hmpay 문구, 앞 두 줄만 '보내 드렸습니다'
      t = t.split("\n").filter((x) => !x.includes("{도착일}")).join("\n").split(" {발송일}").join("").split("{발송일} ").join("").split("{발송일}").join("")
        .split("보내 드립니다").join("보내 드렸습니다");
    }
    const w = shipWords();
    t = t.split("{확인말}").join(/무통장/.test(String(c.trial_pay_method || "")) ? "입금을 확인했고" : "결제를 확인했고").split("{발송일}").join(w.ship).split("{도착일}").join(w.arrive);
  }
  if (s.page_url) t = t.replace("{링크}", `${String(s.page_url)}?t=${c.result_code}`);
  if (t.includes("{계좌}")) { const bank = await bankText(c); if (bank === null) return null; t = t.split("{계좌}").join(bank); }
  const score = (c.blood_flow_score !== null && c.blood_flow_score !== undefined && c.vessel_score !== null && c.vessel_score !== undefined)
    ? `혈관체크 결과 '${worstStage(c)}' 단계 · 혈류 ${shown(Number(c.blood_flow_score))}점 · 혈관 ${shown(Number(c.vessel_score))}점 (높을수록 좋아요)` : "";
  const tv = fillLetterVars(t, c); if (tv === null) return null; t = tv;
  return t.split("{금액}").join(priceOf(c)).split("{상담사 전화}").join(tel || SENDER_TEL).split("{점수}").join(score);
}
/* 2026-12-10 로터스 "김부용가 고친 문장이 엔진에서 제대로 나가게": [자동 문자]에서 편지 문구(d0~3고)를 고쳐 적어도
   손님마다 달라지는 줄은 엔진이 채우는 자리표시. 값 = 엔진 기본 편지 문장(letterText) 그대로라 손님 경우(점수 없음·맥압·증상 없음 등)가 모두 맞음.
   {판정문장}·{결과안내}(d0) · {증상첫줄}·{증상답}·{증상까닭}(d1) · {혈관첫줄}(d2) · {3고말}(3고) · {혈류점수}·{혈관점수}·{혈류단계}·{혈관단계}
   되돌리기 = 보관/sms-engine_2026-12-10_before_d0-placeholders.ts */
function fillLetterVars(t: string, c: Row): string | null {
  const part = (key: string, i: number) => String(letterText(key, c).split("\n\n")[i] || "");
  const noWho = (x: string) => x.replace(/^김윤입니다\.\n/, "");
  const R: Record<string, () => string> = {
    "{판정문장}": () => part("d0", 0), "{결과안내}": () => manualLead(c) ? MANUAL_D0_GUIDE.split("{이름}").join(String(c.name || "").trim() || "고객") : part("d0", 2),
    "{증상첫줄}": () => part("d1", 0), "{증상답}": () => noWho(part("d1", 1)), "{증상까닭}": () => part("d1", 2),
    "{혈관첫줄}": () => part("d2", 0),
    "{3고말}": () => {
      const b = arr(c.answers_b), dx = [[1, "고혈압"], [3, "고혈당"], [2, "고지혈"]].filter(([i]) => b[i as number] === "예").map(([, n]) => n as string);
      const mkx = !checked(c) && (!!mkNums(c) || mkQuiz(c) || mkD0S(c) || manualLead(c));
      return dx.length === 3 ? "세 가지 다 있다고 답하셨지요, 이 편지는 꼭 읽어 보셔야 합니다"
        : dx.length === 2 ? `${dx[0]}에 ${dx[1]}까지 있다고 답하셨지요, 꼭 읽어 보시길 권합니다`
        : dx.length === 1 ? `지금은 ${dx[0]}만 있으셔도 꼭 알아 두셔야 할 이야기입니다`
        : mkx && !b.length ? "알아 두시면 좋은 이야기입니다"
        : "지금은 셋 다 없으셔도 알아두시면 좋은 이야기입니다";
    },
  };
  for (const k of Object.keys(R)) if (t.includes(k)) t = t.split(k).join(R[k]());
  if (/\{혈(류|관)(점수|단계)\}/.test(t)) {
    if (!hasScore(c)) return null;   // 점수 없는 손님에게 빈칸 문자가 나가지 않게
    t = t.split("{혈류점수}").join(String(shown(Number(c.blood_flow_score)))).split("{혈관점수}").join(String(shown(Number(c.vessel_score))))
      .split("{혈류단계}").join(stage(Number(c.blood_flow_score))).split("{혈관단계}").join(stage(Number(c.vessel_score)));
  }
  return t;
}

// 시트 dueKey()와 같은 규칙 + 승인 템플릿 v1(체크 안 한 리드는 d1~d7 대신 chk2·chk3 후 중단) + 단계별 문자(2026-10-26)
function dueKey(c: Row, daily: boolean, done: string[], sentToday: boolean, helpTel: string): string | null {
  if (c.sms_stopped === true) return null;
  if (directQuiet(c)) return null;   // v97 바로 체험 손님: 신청 전 문자 없음
  if (!c.result_code && c.momse) return momseKey(c, daily, done, sentToday);   // 2026-11-26 몸세 여정
  if (!c.result_code || digits(c.phone).length < 10) return null;
  const confirmAt = c.purchase_confirmed_at ? Date.parse(c.purchase_confirmed_at) : NaN;
  const thankedAt = c.purchase_thanked_at ? Date.parse(c.purchase_thanked_at) : NaN;
  if (!isNaN(confirmAt) && (isNaN(thankedAt) || thankedAt < confirmAt)) return done.includes("buy") ? "rebuy" : "buy";
  const st = stageOf(c);
  if (st === 7) {   // 구매 발송: b문자만
    if (!daily || sentToday) return null;
    return careKey(daysSince(c.purchase_shipped_at), done, String(c.purchase_ship_ref || "").includes("|R"), c.consent === true);
  }
  if (st === 6) return null;   // 구매 확정 ~ 발송 전: buy 하나만(위에서)
  if (st === 4) return (!done.includes("pay") && !done.includes("t0") && (!daily || !sentToday)) ? "pay" : null;
  if (st === 5) {
    if (!done.includes("t0")) return "t0";
    if (!daily || sentToday) return null;
    const n = trialDayOf(c); if (n < 1) return null;   // 2026-11-02: 주말 건너 도착 예상일부터
    for (let i = 0; i < TRIAL_KEYS.length && i < n; i++) if (!done.includes(TRIAL_KEYS[i])) return TRIAL_KEYS[i];
    return null;
  }
  if (st === 3) {   // 체험 신청: acct·help·refund 3일, 그 뒤는 TM 전화(편지·d0 안 보냄)
    if (!daily || sentToday) {
      // 즉시: 신청 직후 계좌 안내(acct)만
      return (!daily && !done.includes("acct") && daysSince(c.trial_applied_at) >= 0) ? "acct" : null;
    }
    const pk = daysSince(c.trial_applied_at); if (pk < 0) return null;
    for (let p = 0; p < PAYWAIT_KEYS.length && p <= pk; p++) {
      if (!done.includes(PAYWAIT_KEYS[p])) {
        if (PAYWAIT_KEYS[p] === "help" && !helpTel) return null;
        if (PAYWAIT_KEYS[p] === "refund" && /혈맥/.test(String(c.trial_pay_method || ""))) continue;   // 2026-11-28 로터스: 혈맥 세트 신청자는 refund 문자 없음
        return PAYWAIT_KEYS[p];
      }
    }
    return null;
  }
  const mkLead = String(c.check_page || "") === "maekap" || isDirect(c);   // v100 바로 체험 손님도 체크 권유 없음   // 2026-12-03 로터스: 맥압 랜딩 리드는 18문항 체크를 시작하지 않았으니 chk·chk2·chk3(체크 마저 하라는 문자) 안 보냄
  if (!daily && !mkLead && chkDue(c, done)) return "chk";
  if (c.consent !== true) return null;
  // 2026-12-05 로터스 "이대로 진행": 맥압 수치만 남긴 분(혈관체크 전) — 0일차 = 들어오고 1시간 뒤(9시~) 혈관체크 권유 mk0, 1일차 9시 mk1.
  //   혈관체크를 마치면 그때부터 혈관체크 손님과 같게(점수 넣은 d0부터). 2일째까지 안 하시면 첫 편지(d0)부터. 체험 신청하면 단계 3으로 넘어가 이 문자 없음
  if (mkD0S(c)) {   // 2026-12-09 D0S (위 mkD0S 설명)
    if (!done.includes("d0s") && !mkJudged(c)) {
      if (sentToday) return null;
      if (String(c.received_at || "") < D0S_START) return daily ? "d0s" : null;   // 기다리던 분: 다음 9시 회차
      const at = Date.parse(String(c.received_at || ""));
      return (!isNaN(at) && Date.now() - at >= 60 * 60000 && hourKST() >= 9) ? "d0s" : null;
    }
    if (mkJudged(c)) done = [...done, "d0"];   // 판정함: d0 자리를 d0s가 채움 → 다음 날 d1부터(같은 날은 sentToday로 막힘)
    else if (!done.includes("d0")) return (daily && !sentToday) ? "d0" : null;   // 판정 안 함: d0s 다음 날 9시 원래 d0
  }
  if (mkNums(c) && !checked(c) && !done.includes("d0")) {
    const k0 = daysSince(c.received_at), at = Date.parse(String(c.received_at || ""));
    if (!done.includes("mk0")) return (!isNaN(at) && Date.now() - at >= 60 * 60000 && hourKST() >= 9) ? "mk0" : null;
    // 2026-12-06 로터스 "한 번 더 권하던 문자는 빼고": mk1 없음 — 혈관체크를 안 하시면 1일차 아침 9시에 첫 편지(d0), 그 뒤 하루 한 통(되돌리기 = 보관/sms-engine_2026-12-06_before_maekap-mk1-off.ts)
    if (k0 < 1 || !daily || sentToday) return null;
  }
  if (mkQuiz(c) && !checked(c) && !done.includes("d0") && (daysSince(c.received_at) < 1 || !daily || sentToday)) return null;   // 2026-12-09 퀴즈 손님: 다음 날 9시 d0
  if (manualLead(c) && !done.includes("d0") && manualWait()) return null;   // 첫 편지 문구 승인 전엔 기다림(체크 권유도 없음)
  if (manualLead(c) && !done.includes("d0") && (daysSince(c.received_at) < 1 || !daily || sentToday)) return null;   // 2026-12-11 '2 잠재' 등록: 다음 날 9시 d0
  if (directLead(c) && !done.includes("d0") && (!HDD0_ON || daysSince(c.received_at) < 1 || !daily || sentToday)) return null;   // v100 바로 체험: 다음 날 9시 DD0
  if (ddLead(c) && !done.includes("d0")) {   // 2026-12-13 DD0 (위 ddLead 설명)
    const h = hourKST(); if (h < 9 || h >= 21) return null;
    const at = Date.parse(String(c.received_at || ""));
            if (DD0_OPEN.has(String(c.customer_no || ""))) return "d0";   // /dd0/을 열면 바로
    // v93 2026-12-13 로터스 "tview만 보내고 DD0은 다음 날 9시로": 체험 페이지를 보고 신청 안 한 손님은 그날 tview만, DD0은 다음 날 9시 회차
    if (c.trial_checked_at) return (daysSince(c.received_at) < 1 || !daily || sentToday) ? null : "d0";
    // v94 2026-12-14 로터스 "네, 10분으로 바꿔": 아무 버튼도 안 누른 혈관체크 손님 첫 문자(DD0) 1시간 → 10분 뒤. 되돌리기 = 보관/sms-engine_2026-12-14_before_d0-10min.ts
    return (!isNaN(at) && Date.now() - at >= 10 * 60000) ? "d0" : null;
  }
  if (letterReady(c) && !done.includes("d0")) return "d0";
  if (sentToday) return null;
  const k = daysSince(c.received_at); if (k < 0) return null;
  if (!letterReady(c)) {   // 승인 템플릿 v1: 체크 안 한 고객 — 다음 날 chk2, 3일째 chk3, 그 뒤 중단
    if (!daily || mkLead) return null;
    if (k >= 1 && !done.includes("chk2")) return "chk2";
    if (k >= 3 && !done.includes("chk3")) return "chk3";
    return null;
  }
  const seq = leadSeq(c);   // v101 체험 편지 반반
  for (let j = 0; j < seq.length && j <= k; j++) if (!done.includes(seq[j])) return (daily || j === 0) ? seq[j] : null;
  return null;
}

// 재체크 결과 (시트 recheckText_와 같음): 직전 회차 → 이번 회차
function recheckPrev(c: Row): [unknown, unknown] {
  const n = Number(c.recheck_count || 0);
  if (n <= 1) return [c.blood_flow_score, c.vessel_score];
  return [c[`recheck${n}_blood_flow_score`], c[`recheck${n}_vessel_score`]];
}
function recheckText(c: Row): string {
  const who = c.name ? `${c.name} 님,\n\n` : "";
  const [pa, pb] = recheckPrev(c), a = c.recheck_blood_flow_score, b = c.recheck_vessel_score;
  // 2026-10-26 로터스: 재체크도 보이는 점수(100 − 원점수, 높을수록 좋음)로
  const none = (v: unknown) => v === null || v === undefined || v === "";
  const part = (lbl: string, o: unknown, n: unknown) => {
    if (none(n)) return `${lbl} `;
    const nn = shown(Number(n));
    if (none(o)) return `${lbl} ${nn}점`;
    const oo = shown(Number(o)), df = nn - oo;
    return `${lbl} ${oo}점 → ${nn}점` + (df > 0 ? ` (${df}점 좋아짐)` : df === 0 ? " (변화 없음)" : "");
  };
  const worse = Number(a) > Number(pa) || Number(b) > Number(pb);
  return `${HEAD}\n${who}재체크 결과입니다.\n${part("혈류", pa, a)}\n${part("혈관", pb, b)}\n\n` +
    (worse ? "김윤이 곧 연락드려 자세히 안내해 드릴게요.\n\n" : "") + `▼ 재체크 결과 보기\n${SITE}/bloodcheck/?t=${c.result_code}`;
}

// ---------- 문구 만들기 (시트 smsTextBase_ + addCallLine_와 같은 모양) ----------
function addCallLine(t: string, tel: string, c: Row) {
  tel = String(tel || "").trim();
  if (!tel || t.includes("☎ ") || /\n문의 0\d/.test(t)) return t;
  const line = "\n" + callTxt(c) + " " + tel + " (김윤)", i = t.indexOf("\n" + OPTOUT_LINE);   // 2026-11-30: 문의 010-9759-8289 (김윤)
  return i > -1 ? t.slice(0, i) + line + t.slice(i) : t + line;
}
function symptomSentence(c: Row, T: Record<string, string>): string {
  const ax = String(c.sub_group || "").split("_")[1];
  const groups: Record<string, number[]> = { a: [5], b: [6, 7, 8], c: [1, 2, 3, 4] };
  const idx = groups[ax]; if (!idx) return "";
  let ans: unknown = c.answers_a;
  if (typeof ans === "string") { try { ans = JSON.parse(ans); } catch (_e) { ans = null; } }
  if (!Array.isArray(ans)) return "";
  const score = (v: string) => (String(v).startsWith("자주") ? 2 : String(v).startsWith("가끔") ? 1 : 0);
  let best = 0, bestQ = 0;
  for (const q of idx) { const s = score(ans[q - 1]); if (s > best) { best = s; bestQ = q; } }
  return bestQ ? (T["sym_A" + bestQ] || "") : "";
}
/* 2026-10-20 (로터스): 결과 블록 = 단계 판정 + 점수(높을수록 좋음) + 걱정되는 신호 + 함께 체크하신 내용 */
const A_TXT = ["손발이 차가움", "손발이 저림", "다리에 쥐가 남", "다리가 부음", "목·어깨가 뻣뻣함", "오후에 머리가 멍함", "숨이 차고 쉽게 피로함", "말할 때 단어가 막힘"];
const B_DX: Record<number, string> = { 1: "고혈압", 2: "고지혈", 3: "고혈당" };          // B2·B3·B4 (0부터 1·2·3)
const B_LIFE: Record<number, string> = { 8: "가족력", 5: "운동 부족", 4: "흡연", 6: "짜고 기름진 식사", 7: "수면 부족·스트레스" };
function arr(v: unknown): string[] {
  if (typeof v === "string") { try { v = JSON.parse(v); } catch (_e) { return []; } }
  return Array.isArray(v) ? v.map(String) : [];
}
function worstStage(c: Row): string {
  const st = [stage(Number(c.blood_flow_score)), stage(Number(c.vessel_score))];
  return st.includes("심각") ? "심각" : st.includes("경계") ? "경계" : st.includes("주의") ? "주의" : "양호";
}
function signals(c: Row): string[] {
  const a = arr(c.answers_a);
  const often = a.map((v, i) => v.startsWith("자주") ? A_TXT[i] + " (자주)" : "").filter(Boolean);
  if (often.length) return often.slice(0, 2);
  return a.map((v, i) => v.startsWith("가끔") ? A_TXT[i] + " (가끔)" : "").filter(Boolean).slice(0, 2);
}
function dxList(c: Row): string[] { const b = arr(c.answers_b); return Object.keys(B_DX).map(Number).filter((i) => b[i] === "예").map((i) => B_DX[i]); }
function lifeList(c: Row): string[] { const b = arr(c.answers_b); return [8, 5, 4, 6, 7].filter((i) => b[i] === "예").map((i) => B_LIFE[i]); }
function resultBlock(c: Row, _T: Record<string, string>): string {
  const a = c.blood_flow_score, b = c.vessel_score;
  if (a === null || a === undefined || b === null || b === undefined) return "";
  const nm = c.name ? `${c.name}님, ` : "";
  const ws = worstStage(c);
  const both = stage(Number(a)) !== "양호" && stage(Number(b)) !== "양호";
  const lowTxt = ws === "심각" ? (both ? "두 점수 모두 많이 낮아요." : "한쪽 점수가 많이 낮아요.") : (ws === "경계" || ws === "주의") ? (both ? "두 점수 모두 관리가 필요한 점수예요." : "한쪽 점수가 관리가 필요한 점수예요.") : "지금은 괜찮은 편이에요.";
  let t = `${nm}혈관체크 결과가 '${ws}' 단계예요.\n\n혈류 ${shown(Number(a))}점 · 혈관 ${shown(Number(b))}점\n(100점 만점, 높을수록 좋아요)\n${lowTxt}`;
  const sg = signals(c); if (sg.length) t += `\n\n특히 걱정되는 신호\n` + sg.map((x) => "· " + x).join("\n");
  const dx = dxList(c), lf = lifeList(c);
  if (dx.length || lf.length) t += `\n\n함께 체크하신 내용` + (dx.length ? `\n· ${dx.join(" · ")} 진단` : "") + (lf.length ? `\n· ${lf.join(" · ")}` : "");
  return t;
}
/* d0 설명 문장: 진단 항목이 있으면 그 이름으로, 양호면 미리 관리, 그 외 일반 */
function d0Why(c: Row): string {
  const dx = dxList(c);
  if (worstStage(c) === "양호") return "지금은 괜찮지만 나이가 들면서 혈류와 혈관은 함께 약해질 수 있어요.\n미리 함께 관리해야 할 이유와 방법을 정리했어요.";
  const nm = ["고혈압", "고혈당", "고지혈"].filter((x) => dx.includes(x)).map((x) => x === "고혈압" ? "혈압" : x === "고혈당" ? "혈당" : "콜레스테롤");
  return (nm.length ? `${nm.join("·")}${nm.length > 1 ? "이 함께 있으면" : (nm[0] === "콜레스테롤" ? "이 높으면" : "이 높으면")}\n혈류와 혈관을 함께 관리해야 해요.` : "혈류와 혈관은 함께 관리해야 해요.") +
    "\n함께 관리해야 할 이유와 방법을 정리했어요.";
}
/* 2026-10-20: 담당 TM 계좌 확인. 신청 직후에는 시트에 새 고객 줄(담당자)이 아직 안 생겨 기본 계좌가 돌아올 수 있음
   (김부용 시험: 신청 1분 뒤 acct에 로터스 기본 계좌가 나감) → 시트가 돌려준 TM이 고객 담당 TM과 다르면 null(이번엔 보내지 않고
   1분 뒤 다시). 신청 후 1시간이 지나도 계속 다르면 그때는 돌아온 계좌로 보냄 */
// 2026-11-29 로터스 "김부용 계좌 맞아": 계좌는 시트(Apps Script) 대신 CRM 상담사 표(tm_profiles.bank_*)에서.
//   손님 담당의 계좌 → 없으면 박김윤(모든 문자 발신 = 박김윤, 계좌 = 농협 예금주 김부용) → 그것도 없으면 null(보내지 않음)
//   예전 시트 방식: 보관/sms-engine_2026-11-29_before_bank_cutoff.ts
let TMBANK: Record<string, Row> = {};
// v98 2026-12-15 로터스 "문자 엔진도 항상 김부용로 고정해": 담당자 계좌표와 상관없이 항상 김윤 체험비 계좌(page_bank와 같음).
//   되돌리기 = 보관/sms-engine_2026-12-15_v97_before_bank-fixed-park.ts
const BANK_FIXED = "농협 302-0619-8594-41 (예금주 김부용)";
async function bankText(c: Row): Promise<string | null> {
  return `${BANK_FIXED} · ${priceOf(c)}`;
}
// 2026-10-19: 문장마다 줄 바꿈(로터스: 문장 사이 간격이 없어 읽기 힘듦)
function lines(body: string): string {
  return String(body || "").replace(/([.?!])\s+(?=\S)/g, "$1\n").trim();
}
/* ===== 2026-10-26 로터스 승인: 상담사 편지 문자 9통(d0·d1·d2·3go·d3~d7) — docs/문자_편지9통_확정_2026-10-26.md =====
   손님 정보(점수·단계·체크한 증상·조건)로 문장을 채운다. 단락은 빈 줄. 체험 링크·혈압약 언급 없음. */
const LETTER_TM = ["김윤", "박김윤", "김윤"];   // 2026-12-01 담당자 이름 박김윤→김윤 ·   // 2026-11-26: 발신·서명은 박김윤(010-9759-8289). 김윤 = 로터스 본인
// 체크 A 8문항(answers_a 순서) — 체크 페이지 문구 그대로
const A_Q = ["여름에도 손끝·발끝이 차갑다", "가만히 있어도 손발이 저리거나 찌릿하다", "자다가 다리에 쥐가 난다", "저녁이 되면 다리가 붓고 무겁다",
  "아침에 일어나면 뒷목·어깨가 뻣뻣하다", "오후만 되면 머리가 멍하고 집중이 안 된다", "계단 두 층만 올라도 숨이 차고 쉽게 지친다", "사람 이름이나 단어가 입에서 맴돌고 안 나온다"];
// 체크 B 9문항(answers_b 순서) — 혈관을 상하게 하는 조건, 체크 페이지 이름 그대로
const B_Q = ["50세 이상", "혈압 높다는 말 들음", "콜레스테롤 높다는 말 들음", "혈당 높다는 말 들음", "흡연", "운동 부족", "짜고 기름진 식사", "수면 부족·스트레스", "가족력(혈압·심장·뇌혈관)"];
const bad = (v: unknown) => v !== null && v !== undefined && v !== "" && stage(Number(v)) !== "양호";
const hasScore = (c: Row) => c.blood_flow_score !== null && c.blood_flow_score !== undefined && c.vessel_score !== null && c.vessel_score !== undefined;
// 2026-12-05 맥압 손님: 18문항 대신 증상 누르기(check_extra.bc_partial.a, 같은 8칸 — 누른 것 '가끔', '이 중에는 없다' = '없음')
function symAns(c: Row): string[] {
  const a = arr(c.answers_a); if (a.length || checked(c) || !(mkNums(c) || mkQuiz(c) || mkD0S(c))) return a;   // 2026-12-09 수치 없는 맥압 손님도
  return arr((((c.check_extra || {}) as Row).bc_partial as Row || {}).a);
}
function pickSym(c: Row, order: number[]): { i: number; v: string } | null {
  const a = symAns(c);
  for (const lv of ["자주", "가끔"]) for (const i of order) if (String(a[i] || "").startsWith(lv)) return { i, v: lv };
  return null;
}
const raGo = (v: string) => v === "자주" ? "'자주'라고" : "'가끔'이라고";
function letterText(key: string, c: Row): string {
  const nm = c.name ? `${c.name} 님` : "고객님";
  const tm = String(c.tm || "").trim();
  const who = "김윤";   // 2026-11-29 로터스 "엔오건강은 이제 잊어버려" (옛: 엔오건강 김윤)   // 2026-11-27 호칭 통일
  const helper = `혈압 관리를 도와드리는 ${who}입니다.`;
  const fs = shown(Number(c.blood_flow_score)), vs = shown(Number(c.vessel_score));
  const fBad = bad(c.blood_flow_score), vBad = bad(c.vessel_score);
  const P: string[] = [];   // 단락
  // 2026-10-31 로터스 승인: 문자는 링크를 열게 하는 것만 — D0~D2 짧은 문구(첫 줄에 손님 본인 이야기, 답은 편지에서). 3go~D7은 반응 보고 같은 방식으로
  const mk = checked(c) ? null : mkNums(c);   // 2026-12-05 혈관체크를 마친 맥압 손님은 점수 편지
  const mq = !checked(c) && !mk && (mkQuiz(c) || mkD0S(c));   // 2026-12-09 수치 없이 퀴즈만 푼 맥압 손님(D0S 판정 안 한 분 포함)
  if (key === "d0" && mk) {   // 2026-12-05 맥압 손님(점수 없음, 두 수치와 간격) — 편지에 없는 답은 약속하지 않음
    P.push(`${nm}, 높은 수치 ${mk.s}, 낮은 수치 ${mk.d}, 그리고 간격 ${Number(mk.s) - Number(mk.d)}.`);
    P.push(`${who}입니다.\n맥압 체크에 남겨 주신 수치, 잘 받았습니다.`);
    P.push(`${nm}이 무엇부터 챙기시면 좋은지\n첫 편지에 적어 두었습니다.`);
  } else if (key === "d0" && mq) {
    P.push(`${nm}, 안녕하세요.`);
    P.push(`${who}입니다.\n맥압 체크에 들러 주셔서 고맙습니다.`);
    P.push(`${nm}이 무엇부터 챙기시면 좋은지\n첫 편지에 적어 두었습니다.`);
  } else if (key === "d0") {
    if (!hasScore(c)) P.push(`${nm}, 안녕하세요.`);
    else if (fBad && vBad) { const a = stage(Number(c.blood_flow_score)), b = stage(Number(c.vessel_score));
      P.push(a === b ? `${nm} 혈류 ${fs}점, 혈관 ${vs}점, 두 쪽 모두 '${a}' 단계입니다.` : `${nm} 혈류 ${fs}점은 '${a}', 혈관 ${vs}점은 '${b}' 단계입니다.`); }
    else if (fBad) P.push(`${nm} 혈류 점수 ${fs}점, '${stage(Number(c.blood_flow_score))}' 단계입니다.`);
    else if (vBad) P.push(`${nm} 혈관 점수 ${vs}점, '${stage(Number(c.vessel_score))}' 단계입니다.`);
    else P.push(`${nm} 혈류 ${fs}점, 혈관 ${vs}점, 두 쪽 모두 좋게 나오셨습니다.`);
    P.push(isHm(c) ? `${who}입니다.\n혈맥 운세에 답해 주신 것으로\n혈류와 혈관 점수를 매겨 보았습니다.`   // 2026-12-07 운세 손님(로터스 승인)
      : `${who}입니다.\n1분 혈관건강 체크 결과를 보내 드립니다.`);
    P.push(!hasScore(c) ? `${nm}이 무엇부터 챙기시면 좋은지\n첫 편지에 적어 두었습니다.`
      : !fBad && !vBad ? `이 점수를 지키시려면 무엇부터 챙기셔야 하는지\n첫 편지에 적어 두었습니다.`
      : `왜 이 점수가 나왔는지,\n${nm}이 가장 먼저 챙기셔야 할 한 가지는 무엇인지\n첫 편지에 적어 두었습니다.`);
  } else if (key === "d1") {
    const mm = manualLead(c);   // 2026-12-11 '2 잠재' 등록 손님은 체크 문항에 답한 적 없음 — 답하셨다고 하지 않음
    const s = pickSym(c, [2, 1, 0, 4, 3, 5, 6, 7]);
    const worry: Record<number, string> = { 0: "어제도 손발이 시리지 않으셨는지", 1: "어제도 손발이 저리지 않으셨는지", 2: "어젯밤에도 종아리에 쥐가 나지 않으셨는지", 3: "어제 저녁에도 다리가 붓고 무겁지 않으셨는지",
      4: "오늘 아침에도 뒷목이 뻣뻣하지 않으셨는지", 5: "어제 오후에도 머리가 멍하지 않으셨는지", 6: "요즘도 숨이 차고 쉽게 지치지 않으셨는지", 7: "요즘도 이름이나 단어가 입에서 맴돌지 않으셨는지" };
    const why: Record<number, string> = { 0: "왜 하필 손발이 시린지", 1: "왜 하필 손발이 저린지", 2: "왜 하필 종아리인지", 3: "왜 저녁만 되면 다리가 무거운지", 4: "왜 아침마다 뒷목이 뻣뻣한지" };
    if (s) {
      P.push(`${nm}, ${worry[s.i]} 걱정됩니다.`);
      // 2026-12-12 로터스 "②로 하자": '나이 탓만이 아닐 수 있습니다' → 알아채신 것을 칭찬하고 지금부터 하면 된다는 희망. 되돌리기 = 보관/sms-engine_2026-12-12_before_d1-hope.ts
      P.push(`${who}입니다.\n${(mk || mq) && !arr(c.answers_a).length ? "이런 날이 있다고 하셨지요." : raGo(s.v) + " 답하셨지요."}\n몸이 보내는 작은 신호를 알아채셨다는 것,\n그것부터 잘하신 일입니다.\n지금 알아채셨으니, 지금부터 하시면 됩니다.`);
      P.push(`${why[s.i] || "왜 이런 불편이 생기는지"},\n오늘 밤부터 무엇을 하시면 되는지 적어 두었습니다.`);
    } else if ((mk || mq || mm) && !symAns(c).some((v) => String(v || "") !== "")) {   // 맥압 손님이 증상 칸을 지나침 — 없다고 하지 않음
      P.push(`${nm}, 요즘 손발이 시리거나 뒷목이 뻣뻣한 날은 없으신지 걱정됩니다.`);
      P.push(`${who}입니다.\n이런 불편, 나이 탓만이 아닐 수 있습니다.`);
      P.push("왜 이런 불편이 생기는지,\n오늘 밤부터 무엇을 하시면 되는지 적어 두었습니다.");
    } else {
      P.push((mk || mq) && !arr(c.answers_a).length ? `${nm}, 손발 시림이나 뒷목 뻣뻣함 같은 불편은 없다고 하셨지요. 다행입니다.`   // 맥압 증상 칸(손발·목·어깨·오후 멍함)
        : `${nm}, 손발 시림이나 종아리 쥐 같은 증상은 없다고 답하셨지요. 다행입니다.`);
      P.push(`${who}입니다.\n증상이 없을 때 챙겨 두면 좋은 이유가 있습니다.`);
      P.push("그 이유와, 오늘 밤부터 무엇을 하시면 되는지 적어 두었습니다.");
    }
  } else if (key === "d2") {
    P.push(!hasScore(c) ? `${nm}, 지금 아프지 않으셔도 안심하기는 이릅니다.`
      : vBad ? `${nm} 혈관 점수 ${vs}점, 지금 아프지 않으셔도 안심하기는 이릅니다.`
      : `${nm} 혈관 점수 ${vs}점, 좋게 나오셨습니다.\n이 상태를 지키는 방법이 있습니다.`);
    P.push(`${who}입니다.\n혈관은 상처가 나도 아프지 않습니다.\n그래서 막히거나 터진 뒤에야 아시는 분이 많습니다.`);
    P.push("겁을 드리려는 말씀이 아닙니다.\n증상이 없는 지금이 챙기기 가장 좋은 때입니다.\n오늘 저녁부터 하실 일을 적어 두었습니다.");
  // 2026-11-01 로터스 승인(슬로건 방식): 3고·D3~D7은 스크롤 없이 한 화면 — 짧은 줄 몇 개, 답은 편지에. 문안 docs/문자_짧게_초안_2026-11-01-3.md
  } else if (key === "3go") {
    const b = arr(c.answers_b), dx = [[1, "고혈압"], [3, "고혈당"], [2, "고지혈"]].filter(([i]) => b[i as number] === "예").map(([, n]) => n as string);
    const L: string[] = dx.length === 3 ? ["고혈압·고혈당·고지혈, 세 가지 다 있다고 답하셨지요.", "이 편지는 꼭 읽어 보셔야 합니다."]
      : dx.length === 2 ? [`${dx[0]}에 ${dx[1]}까지 있다고 답하셨지요.`, "이 편지는 꼭 읽어 보시길 권합니다."]
      : dx.length === 1 ? [`지금은 ${dx[0]}만 있으셔도,`, "고혈압·고혈당·고지혈은 함께 오는 경우가 많습니다."]
      : (mk || mq || manualLead(c)) && !b.length ? ["고혈압·고혈당·고지혈은 함께 오는 경우가 많습니다."]   // 2026-12-05 맥압 손님은 이 질문에 답하지 않음 — '셋 다 없으셔도'라 하지 않음
      : ["지금은 셋 다 없으셔도,", "고혈압·고혈당·고지혈은 함께 오는 경우가 많습니다."];
    P.push([...L, "왜 이 셋은 함께 올까요?", "셋을 한 번에 챙기는 방법은 없을까요?", "오늘 편지에서 알려 드립니다."].join("\n"));
  } else if (key === "d3") {
    P.push(["중국 황실도 쓴 단삼 혈압 관리 비법.", "대한민국에서 단 1,290분만 알고 있습니다.", "피도 돌리고 혈관도 챙기는 단삼,",
      "그런데 단삼으로 혈압 관리하는 진짜 비법은 따로 있습니다.", "2000년의 비법을 현대화한 단삼 혈압 관리법.", (mk || mq) ? "맥압 체크하신 분께만 공개합니다." : isHm(c) ? "혈맥 운세에 참여하신 분께만 공개합니다." : "혈관체크하신 분께만 공개합니다."].join("\n"));   // 2026-12-07 운세 손님
    // 1,290 = 천혈단 구매자 수(로터스, 2026-11-01). 늘면 바꿀 것. 판매 기록을 근거로 보관
  } else if (key === "d4") {
    // 2026-11-01 로터스 문장 2판(의사들이 콩팥·눈 검사를 권하는 이유). '예방하세요' → 삭제(질병 예방 표현 금지)
    P.push(["왜 의사들은 고혈압이 있는 분께 콩팥과 눈 검사를 꾸준히 권할까요?", "혈압이 오래 높으면 콩팥이 나빠지고 망막이 상할 수 있기 때문입니다.",
      "그 시작은 가는 혈관입니다.", "가는 혈관 끝까지 피를 보내는 비법.", "오늘 편지에서 확인하세요."].join("\n"));
  } else if (key === "d5") {
    // 2026-11-01 로터스 문장(혈관이 상했다면 피만 돌려서는 — 편지 둘째 오해). '효과가 미미'(타 제품 비방) → '그때뿐', '회복되지 않는다' → '저절로 좋아지지 않는다', '정수' 삭제
    P.push(["혈액순환에 좋다는 영양제·건강식품,", "왜 고혈압이신 분들은 \"그때뿐\"이라고 하실까요?",
      "이미 혈관이 상해 있다면, 피를 아무리 잘 돌려도", "상한 혈관은 저절로 좋아지지 않기 때문입니다.",
      "피만 돌리지 않고, 혈관에 도움 되는 성분까지 채우는 이중 혈압 관리 비법.", "오늘 편지에서 알려 드립니다."].join("\n"));
  } else if (key === "d6") {
    // 2026-11-01 로터스 문장(가글 습관 → 산화질소). '큰일 나는' → '꼭 아셔야 할 것', 단정 → '쉬운·연구가 있다', '고혈압을 위한' → '혈압 관리를 위한'
    P.push(["고혈압이신 분이 매일 가글을 하신다면 꼭 아셔야 할 것.", "그 비밀은 산화질소에 있습니다.",
      "고혈압이신 분께 부족하기 쉬운 산화질소,", "살균 가글이 그 재료까지 줄인다는 연구가 있습니다.",
      "산화질소가 뭐길래? 그리고 어떻게 채워야 할까요?", "혈압 관리를 위한 산화질소 보충 비법, 오늘 편지에서 확인하세요."].join("\n"));
  } else if (key === "d7") {
    // 2026-11-01 로터스 문장(마지막 체험 안내·저장해 두고 보기). '절실합니다'(훈계) → '하지 않으셔도 괜찮습니다…더 중요하니까요'
    P.push(["오늘이 지나면 더 이상 체험 안내는 없습니다.", "체험은 하지 않으셔도 괜찮습니다.", `${nm}의 혈압 관리가 더 중요하니까요.`,
      "그 혈압 관리에 꼭 필요한 핵심만 딱 담았습니다.", "오늘 편지는 저장해 두시고 수시로 꺼내 보세요."].join("\n"));
  }
  return P.join("\n\n");
}

/* 2026-11-01 로터스 승인: 체험 편지 문자 t0~t3 — 슬로건 방식(문안 docs/문자_체험편지_초안_2026-11-01.md). 손님 이름은 첫 줄에 함께.
   옛 문안: 보관/sms-engine_index_2026-11-01_before_trialsms.ts */
function nmOf(c: Row): string { return c.name ? `${c.name} 님` : "고객님"; }
function t0Text(c: Row): string {
  return [`${nmOf(c)}, 체험비 입금 확인했고 오늘 체험분을 보내 드렸습니다.`, "\"사흘 먹으면 혈압이 좀 내려가나요?\"",
    "체험하시는 분들께 가장 많이 듣는 질문입니다.", "솔직한 답과, 첫 포 전에 꼭 준비하실 두 가지를 오늘 편지에 담았습니다."].join("\n");
}
function t1Text(c: Row): string {
  return [`${nmOf(c)}, 체험분은 받으셨는지요?`, "아침 첫 포 하나로, 내 혈관이 반응하는지 두 가지로 확인하실 수 있습니다.",
    "검지지 색, 그리고 혈압.", "단, 첫 포 전에는 양치를 잠시 미뤄 주세요.", "왜 그런지, 순서와 함께 오늘 편지에 담았습니다."].join("\n");
}
function t2Text(c: Row): string {
  return [`${nmOf(c)}, 어제 첫 포는 잘 드셨는지요?`, "드시고 30분 뒤에 혈압을 재 보시라고 말씀드렸지요.",
    "10분도, 1시간도 아닌, 왜 하필 30분일까요?", "그 30분 동안 몸 안에서 일어나는 일을 오늘 편지에 담았습니다."].join("\n");
}
/* t3: 혜택 안내라 광고 문자. 환급 = 체험 마지막 날부터 7일 안 본품 구매(편지 care-t3), 특강 = 장태순 박사 온라인 특강(1회 49,000원 상당, 체험자만) */
function t3Text(c: Row, url: string): string {
  return [
    [`${nmOf(c)}, 3일 체험이 끝나갑니다. 내 몸에서 무엇을 느끼셨나요?`, "3일 동안 보신 것은 '반응'입니다. 여기서 멈추면 반응도 함께 멈춥니다.",
      "반응과 회복은 무엇이 다를까요?", "7일 안에 본품을 구매해 계속 드실 분께는", "체험비 9,000원을 돌려 드리고, 개발자 장태순 박사 특강에 무료로 초대합니다.",
      "내일 3일의 기록을 함께 보려고 전화드리겠습니다."].join("\n"),
    url,
  ].join("\n\n");
}

// 2026-11-01: 링크 위에 "누르면 무엇이 열리는지" 한 줄(▶ 주소만 있던 것)
function linkLabel(key: string, c: Row): string {
  if (key === "chk" || key === "chk2" || key === "chk3") return "▼ 1분 혈관건강 체크하기";
  if (key === "tview") return "▼ 체험 신청 이어서 하기";
  if (key === "d0s") return "▼ 내 맥압 판정 받기";   // 2026-12-09 D0S
  if (key === "mk0") return "▼ 나머지 반쪽 확인하기";   // 2026-12-05 맥압 손님 혈관체크 권유
  if (key === "mk1") return "▼ 내 가는 혈관 점수 보기";
  if (key === "buy" || key === "rebuy") return "▼ 혈맥 세트 이야기 열기";   // 링크 = 구매 감사 페이지(단삼·개발 이야기), 주문 페이지 아님 · 2026-12-05 로터스: 천혈단 → 혈맥 세트(옛: ▼ 천혈단 이야기 열기)
  if (/^t[0-3]$/.test(key)) return "▼ 오늘 체험 편지 열기";
  if (key === "d7") return "▼ 오늘 편지 읽기";   // 로터스 2026-11-01
  return key === "d0" ? "▼ 첫 비법 편지 열기" : "▼ 비법 편지 열기";
}
function link(key: string, c: Row, url: string): string { return `${linkLabel(key, c)}\n${url}`; }
// 2026-11-01 로터스: 문자 제목(휴대폰 맨 위 굵은 글씨) = "고혈압 이중관리 비법: (그날의 핵심)" — '상담사의 편지'는 열 이유가 없음.
//   ':' 사용(줄표 '—'는 알리고 장문에서 깨질 수 있음). 편지 아닌 안내 문자는 "엔오건강 상담실"
const TITLE_SUB: Record<string, string> = {
  d0: "첫 편지", d1: "몸이 보내는 신호", d2: "아프지 않아도", "3go": "3고 한 번에 챙기기", d3: "단삼의 비밀",
  d4: "가는 혈관", d5: "그때뿐인 이유", d6: "가글과 산화질소", d7: "마지막 편지",
  t0: "3일이면 혈압이 내려갈까요", t1: "한 포로 두 가지 확인", t2: "왜 하필 30분일까요", t3: "반응과 회복",
};
// 2026-11-29 로터스: "문자 앱에 첫 문자가 왔을 때 보이는 화면에서도 (광고)[김윤]" — 제목 = 첫 줄 머리말과 같게
//   광고 문자 = (광고)[김윤], 안내 문자 = [김윤] (옛: 엔오건강 2027 몸세 / 브랜드: 그날의 핵심)
// 2026-11-29 로터스 "광고 글자가 두 번 안 나오게": (광고)는 본문 첫 줄에만, 휴대폰 굵은 제목에서는 뺀다
// 2026-11-29 로터스 "굵은 제목 없이 바로 [Web발신] (광고)…": 제목 칸을 비워 보냄. 되돌리려면 false
const NO_TITLE = true;   // (빈 제목은 알리고·휴대폰이 본문 앞부분을 잘라 채워서 지저분 → 아래 고정 제목을 씀)
// 2026-11-29 로터스 선택: 굵은 제목 = "엔오건강연구소" (모든 문자 같게)
const FIXED_TITLE = "엔오건강연구소";
// 2026-12-01 로터스 "문자 제목은 모두 우리가 지정": [자동 문자] 단계의 '휴대폰 제목' 그대로((광고) 포함). 비었거나 44바이트 넘으면 '엔오건강연구소'
// 2026-12-05 로터스 "휴대폰 제목에는 {이름}님의 첫째 기둥 압에 숨겨진 비밀 이런 식으로": 제목의 {이름} = 손님 이름.
//   이름이 없거나 넣으면 44바이트를 넘으면 '{이름}님의 '·'{이름}님 '을 빼고, 그래도 넘으면 '엔오건강연구소'
function stepTitle(sx: Row | undefined, c?: Row): string {
  let raw = String((sx && sx.title) || "").trim(); const nm = String((c && c.name) || "").trim();
  if (c && !checked(c) && mkAny(c)) raw = raw.split("혈관체크").join("맥압 체크");
  if (c && sx && sx.key === "d0" && !checked(c) && !mkNums(c) && (mkQuiz(c) || mkD0S(c))) raw = "{이름}님께 드리는 첫 편지";   // 2026-12-09 수치 없는 맥압 손님 첫 편지: '결과' 없음   // 2026-12-06 혈관체크 안 한 맥압 손님: "○○님의 맥압 체크 결과와 첫 편지"
  if (c && sx && sx.key === "d0" && manualLead(c)) raw = "{이름}님께 드리는 첫 편지";   // 2026-12-11 '2 잠재' 등록 손님(체크 안 함): 맥압 손님과 같은 제목
  if (c && isHm(c)) raw = raw.split("혈관체크 결과와").join("혈류·혈관 점수와");   // 2026-12-07 운세 손님 d0: "○○님의 혈류·혈관 점수와 첫 편지"
  const by = (t: string) => [...t].reduce((n, ch) => n + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);
  const ok = (t: string) => t && t !== "엔오건강" && by(t) <= 44 && !t.includes("{");
  const withName = nm ? raw.split("{이름}").join(nm) : "";
  if (withName && ok(withName)) return withName;
  const noName = raw.split("{이름}님의 ").join("").split("{이름}님 ").join("").split("{이름}님").join("").split("{이름}").join("").trim();
  return ok(noName) ? noName : FIXED_TITLE;
}
function noAd(t: string): string { return String(t || "").replace(/^\s*\(광고\)\s*/, "").trim() || String(t || "").trim(); }
export function titleOf(key: string, c: Row): string {
  const ad = key.startsWith("mz") || key.startsWith("chk") || key === "mk0" || key === "mk1" || key === "d0s" || key === "tview" || key === "t3" || key === "b6" || key === "3go" || LEAD_KEYS.includes(key) || /^d\d+$/.test(key);
  return ad ? AD_HEAD : HEAD;
}

// 2026-12-02 로터스 승인(docs/혈맥운세_이어보기_문자_초안_2026-12-02.md): 혈맥 운세를 시작하고 결과까지 안 본 분께 '이어 보기' 문자
//   hm_resume1 = 시작(마지막 저장) 다음 날 9시, hm_resume2 = 사흘째~엿새째 9시(마지막). 첫째 괘(7문항)를 마쳤고 '자주/가끔' 신호가 있으면 A(신호 인용), 아니면 B
//   링크 = /momse/?c=명단코드 → 페이지가 '이어서 답하기'로 멈춘 곳부터. 대상·명단 코드 = hm_resume_list() (sql/2026-12-02_hm_resume_sms.sql)
const HM_SIG: Record<string, string> = { "1": "한밤중에 다리에 쥐가 나서 잠이 깬다", "2": "아침에 눈을 뜨면 뒷목이나 어깨가 뻣뻣하다", "4": "방 안은 따뜻한데 손끝이나 발끝은 차갑다",
  "5": "가만히 앉아 있는데도 손이나 발이 찌릿하다", "6": "잘 아는 사람인데도 이름이 입안에서 맴돌고 바로 나오지 않는다", "7": "저녁에 양말을 벗으면 발목에 자국이 깊게 남는다" };
export function hmResumeText(key: string, c: Row, code: string): string {
  const hp = ((c.check_extra || {}) as Row).hm_partial || {}, qa = hp.qa || {}, n = Number(hp.n) || 0;
  const nm = String(c.name || "").trim(), who = nm ? `${nm}님, ` : "";
  let sig = "", ans = "";
  if (n >= 1) for (const want of ["자주", "가끔"]) { for (const q of ["1", "2", "4", "5", "6", "7"]) if (qa[q] === want) { sig = HM_SIG[q]; ans = want; break; } if (sig) break; }
  const url = `${SITE}/momse/?c=${code}`, rest = n >= 12 ? "마지막 괘 하나" : (n >= 7 ? "두 괘" : "물음");   // 2026-12-02 로터스 "문항마다 CRM 기록": 첫째 괘 중간(1~6문항)에 나간 분 = '남은 물음만'(이어 보기 화면과 같은 말)
  const body = key === "hm_resume1"
    ? (sig ? `${who}어제 혈맥 운세에서\n'${sig}'에 '${ans}'${ans === "가끔" ? "이라고" : "라고"} 답하셨지요.\n\n이 신호가 불의 해 정미년에 무엇을 보여 주는지,\n남은 ${rest}만 답하시면\n네 기둥과 함께 보실 수 있습니다.\n\n▶ 이어서 보기\n${url}`
           : `${who}어제 시작하신\n2027 혈맥 운세가 아직 펼쳐지지 않았습니다.\n\n정미년, 내 혈맥의 네 기둥\n압·청·적·유 가운데 어디를 먼저 살필지\n마저 답하시면 바로 보실 수 있습니다.\n\n▶ 이어서 보기\n${url}`)
    : (sig ? `${who}혈맥 운세에서 답해 주신\n'${sig}'.\n\n정미년의 불 기운으로 보면\n이 신호에는 따로 뜻이 있습니다.\n그 뜻은 결과의 '내 신호로 보는 정미년'에서\n풀어 드립니다.\n\n이 안내는 이번이 마지막입니다.\n▶ ${url}`
           : `${who}2027 혈맥 운세\n마지막 안내입니다.\n\n정미년은 화롯불처럼 은근히 타는 불의 해입니다.\n내 혈맥의 네 기둥이 이 불 기운에\n어떻게 닿는지 확인해 보세요.\n\n▶ ${url}`);
  return `${AD_HEAD}\n${body}\n${OPTOUT_LINE}`;
}

// 2026-12-02 로터스 "이 문구로 만들기": 혈맥 운세 광고 문자 링크를 열고 시작 버튼을 안 누른 명단 손님께 한 번(hm_open1). 대상 = hm_open_list() (sql/2026-12-02_hm_open_sms.sql)
export function hmOpenText(c: Row): string {
  const nm = String(c.name || "").trim();
  const url = `${SITE}/momse/?c=${String(c.__hmopen || "")}`;
  return `${AD_HEAD}\n${nm ? nm + "님, " : ""}정미년 혈맥 운세를 바빠서 미뤄 두셨다면\n오늘 1분만 내 보세요.\n\n태어난 해와 스무 가지 물음으로,\n올해 ${nm ? nm + "님이 " : ""}먼저 살피셔야 할\n혈맥 기둥을 짚어 드립니다.\n\n▶ ${url}\n${OPTOUT_LINE}`;
}

// 2026-12-09 D0S 문구(로터스 승인 전 초안 — 승인되면 그대로 바꿈)
function d0sText(c: Row): string {
  const nm = c.name ? `${c.name} 님` : "고객님";
  return `${nm}, 혈압을 재시면 수축기 혈압부터 보시지요?\n\n그런데 혈관의 탄력은\n수축기 혈압과 이완기 혈압의 차이, 맥압에 드러납니다.\n\n${nm}의 맥압은 괜찮을까요?\n혈압계에 뜬 두 수치만 적으시면 바로 판정해 드립니다.`;
}

// 2026-12-05 로터스 "네, 이대로 진행": 맥압 손님 혈관체크 권유(0일차 mk0 · 1일차 mk1). 혈관체크 링크(?t=)는 이름·번호를 다시 묻지 않음
function mkText(key: string, c: Row): string {
  const nm = c.name ? `${c.name} 님` : "고객님", m = mkNums(c) as Row, gap = Number(m.s) - Number(m.d), k0 = daysSince(c.received_at);
  if (key === "mk0") { const dw = k0 >= 1 ? "어제" : "오늘";
    return `${nm}, ${dw} 적어 주신 두 수치의 간격 ${gap}.\n\n이 간격은 심장에서 막 나온 큰 혈관의 사정을 보여 줍니다.\n그런데 손끝·발끝까지 피를 나르는 가는 혈관은\n이 간격에 잘 드러나지 않습니다.\n\n${dw} 보신 것은 반쪽입니다.\n나머지 반쪽, ${nm}의 가는 혈관은 지금 어떤지\n1분이면 점수로 보실 수 있습니다.`; }
  const dw = k0 === 1 ? "어제" : "지난번에";
  return `${nm}, ${k0 === 1 ? "어젯밤" : "요즘"} 손발은 따뜻하셨나요?\n\n방은 따뜻한데 손끝·발끝이 차다면\n큰 혈관보다 가는 혈관 쪽에서 보내는 신호일 수 있습니다.\n${dw} 보신 간격 ${gap}에는 이 부분이 담기지 않았습니다.\n\n1분이면 ${nm}의 가는 혈관을 점수로 보실 수 있습니다.\n점수를 보시면, 그 점수에 맞춘 첫 편지를 바로 보내 드립니다.`;
}

async function buildText(key: string, c: Row, T: Record<string, string>, helpTel: string): Promise<string | null> {
  /* 2026-12-14 로터스 "가 문장으로 이 페이지 손님에게만 보내": 바로 체험 페이지(/hm-direct/, trial_pay_method에 '바로체험') 신청 손님의
   신청 직후 계좌 문자(acct) 끝에 혈관체크·2027 혈맥 달력 링크. 혈관체크를 이미 한 손님은 달력만. 다른 체험 페이지 손님은 그대로 */
function directAcctExtra(c: Row): string {
  if (!/바로체험/.test(String(c.trial_pay_method || "")) || !c.result_code) return "";
  const code = c.result_code;
  const cal = `2027 혈맥 달력\n드시기 전·30분 뒤 혈압을 적는 휴대폰 달력입니다.\n절기마다 혈압관리 팁이 들어 있습니다.\n▼ ${SITE}/hm-cal/?t=${code}`;
  if (checked(c)) return `\n\n체험분이 도착하기 전에, 이것부터 열어 두세요.\n\n${cal}`;
  return `\n\n체험분이 도착하기 전에, 두 가지를 먼저 해 두세요.\n\n① 1분 혈관체크\n내 혈압의 문제가 혈류 부족인지, 혈관 문제인지 1분이면 점수로 보실 수 있습니다.\n▼ ${SITE}/bloodcheck/?t=${code}\n\n② ${cal}`;
}

  const code = c.result_code;
  const who = c.name ? `${c.name} 님,\n\n` : "";   // 2026-10-19: 이름은 따로 한 줄
  const scoreTxt = (c.blood_flow_score !== null && c.blood_flow_score !== undefined && c.vessel_score !== null && c.vessel_score !== undefined)
    ? `혈관체크 결과 '${worstStage(c)}' 단계 · 혈류 ${shown(Number(c.blood_flow_score))}점 · 혈관 ${shown(Number(c.vessel_score))}점 (높을수록 좋아요)\n` : "";
  const ad = (body: string, url: string, after = "") => `${AD_HEAD}\n${body}\n\n${link(key, c, url)}${after ? "\n\n" + after : ""}\n${OPTOUT_LINE}`;
  const helpTxt = "\n" + callTxt(c) + " " + helpTel;
  const trialUrl = `${SITE}/cheon-trial/?t=${code}`;
  const careUrl = `${SITE}/care-${key}/?t=${code}`;
  let t = "";
  if (key.startsWith("mz")) return momseText(key, c);   // 2026-11-26 몸세 여정(승인 문구 그대로, 상담 줄 안 붙임)
  if (key === "hm_resume1" || key === "hm_resume2") return hmResumeText(key, c, String(c.__hmcode || ""));   // 2026-12-02 이어 보기(상담 줄 안 붙임)
  if (key === "hm_open1") return hmOpenText(c);   // 2026-12-02 열고 시작 안 한 명단 손님(상담 줄 안 붙임)
  // v103 2026-12-17 로터스 "바로 체험 손님도 체험 이어보기 페이지로 — 네, 바꿔 줘": 글(DIRECT_TVIEW)은 그대로, 링크만 /hm-direct/ → /cheon-trial/?t=코드
  //   (이미 읽은 같은 글 대신 경동맥 초음파·열화상 사진이 있는 체험 이어보기 페이지). 되돌리기 = 보관/sms-engine_2026-12-17_v102server_before_direct-tview-cheon.ts
  if (key === "tview" && directView(c)) t = ad(who + scoreTxt + lines(DIRECT_TVIEW), code ? trialUrl : `${SITE}/hm-direct/?c=${directCC(c)}`);   // v99 바로 체험 → v103 링크 /cheon-trial/
  else if (key === "tview") t = ad(who + scoreTxt + lines(T.tview), trialUrl);
  else if (key === "acct" || key === "refund") {
    const bank = await bankText(c); if (bank === null) return null;   // 담당 TM 계좌가 아직 확인 안 됨 → 다음 회차에
    t = key === "acct" ? `${HEAD}\n${who}${scoreTxt}${lines(T.acct)}\n\n${bank}\n${helpTxt}${directAcctExtra(c)}` : `${HEAD}\n${who}${lines(T.refund)}\n\n${bank}\n${helpTxt}`;
  }
  else if (key === "help") {   // 2026-10-22 로터스: 점수 → 계좌 → "결제 불편하신가요? 카드는 전화" → 전화 줄
    const bank = await bankText(c); if (bank === null) return null;
    t = `${HEAD}\n${who}${scoreTxt}${bank ? "\n" + bank + "\n" : ""}\n${lines(T.help)}\n${helpTxt}`;
  }
  else if (key === "buy" || key === "rebuy") t = `${HEAD}\n${who}${lines(T[key])}\n\n${link(key, c, `${SITE}${BUY_PATH}?t=${code}`)}`;
  else if (key === "d0s") t = ad(d0sText(c), `${SITE}${D0S_PATH}?t=${code}`);   // 2026-12-09 D0S → 판정 랜딩
  else if ((key === "mk0" || key === "mk1") && mkNums(c)) t = ad(mkText(key, c), `${SITE}/bloodcheck/?t=${code}`);   // 2026-12-05 로터스 승인 문구
  else if (key === "chk" || key === "chk2" || key === "chk3") t = ad(who + lines(T[key]), `${SITE}/bloodcheck/?t=${code}`);
  else if (key === "pay") t = `${HEAD}\n${who}${lines(T.pay)}`;
  else if (key === "t0") t = `${HEAD}\n${t0Text(c)}\n\n${link(key, c, careUrl)}`;
  else if (key === "t1") t = `${HEAD}\n${t1Text(c)}\n\n${link(key, c, careUrl)}`;
  else if (key === "t2") t = `${HEAD}\n${t2Text(c)}\n\n${link(key, c, careUrl)}`;
  else if (key === "t3") t = `${AD_HEAD}\n${t3Text(c, link(key, c, careUrl))}\n${OPTOUT_LINE}`;
  else if (LEAD_KEYS.includes(key)) t = ad(letterText(key, c), careUrl, key === "d0" ? (helpTel && LETTER_TM.includes(String(c.tm || "").trim())
      ? `내일 아침 9시쯤 두 번째 편지를 보내 드립니다.\n이 번호를 '김윤'으로 저장해 두시면 놓치지 않으십니다.`   // 2026-11-02: 담당 상담사 번호로 발신
      : `내일 아침 9시쯤 두 번째 편지를 보내 드립니다.\n이 번호(${SENDER_TEL})를 '${BRAND}'으로 저장해 두시면 놓치지 않으십니다.`) : "");   // 2026-12-05 맥압 0일차 추신은 mk0·mk1 문자로 바뀜(보관/sms-engine_2026-12-05_before_maekap-mk01.ts)
  else if (key.startsWith("d") || key === "b6") t = ad(who + lines(T[key]), careUrl);
  else if (key === "consult_miss") t = `${HEAD}\n${who}${lines(T.consult_miss)}`;
  else if (key === "consult") {   // 시트 consultRequested_와 같은 문구
    const body = (c.tm && helpTel) ? `김윤이 ${helpTel} 번호로 전화드립니다. ` : "김윤이 곧 전화드립니다. ";
    t = `${HEAD}\n${who}상담 신청이 접수되었습니다.\n${lines(body + "바쁘시더라도 꼭 받아 주시고, 다음 통화 약속이라도 잡으셔서 " + (c.name ? c.name + "님의 " : "") + "건강 고민을 해소해 보세요.")}`;
  } else if (key === "rc") t = recheckText(c);
  else t = `${HEAD}\n${who}${lines(T[key] || "")}\n\n${link(key, c, careUrl)}`;
  return addCallLine(t, helpTel, c);
}

// 2026-12-04 로터스 "네, 고쳐 주세요": 서버는 한 번에 1,000줄까지만 돌려줌(Data API Max rows).
//   고객·발송 기록이 1,000줄을 넘으면 손님이 빠지거나(문자 못 받음) 보낸 기록을 못 봐 같은 문자가 또 나감 → 1,000줄씩 끝까지 읽음.
//   읽다가 오류가 나면 회차를 멈춤(기록 일부만 보고 보내면 중복 발송). 되돌리기 = 보관/sms-engine_2026-12-04_before_paging.ts
const PAGE = 1000;
// deno-lint-ignore no-explicit-any
async function readAll(what: string, make: () => any, orderCol: string): Promise<Row[]> {
  const out: Row[] = [], seen = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make().order(orderCol, { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw new Error("read-fail " + what + ": " + error.message);
    // 읽는 사이 새 손님이 들어와 줄이 밀리면 같은 줄이 두 번 올 수 있음 → 한 번만(같은 손님에게 한 회차 두 통 방지)
    for (const x of (data || [])) { const k = x[orderCol]; if (k != null) { if (seen.has(String(k))) continue; seen.add(String(k)); } out.push(x); }
    if (!data || data.length < PAGE) return out;
  }
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey());
  const { data: st, error: stErr } = await sb.from("sms_settings").select("*").eq("id", 1).single();
  // 거절 이유를 응답에 남김(비밀값 자체는 안 보여 줌) — net._http_response에서 확인 가능
  if (!st) return new Response("forbidden: settings-unreadable " + (stErr ? stErr.message : "no-row") + " (keylen " + serviceKey().length + ")", { status: 403 });
  const hk = req.headers.get("x-cron-key") || "";
  if (hk !== st.cron_key) return new Response("forbidden: key-mismatch (got " + hk.length + " chars)", { status: 403 });
  if (st.mode === "off") return new Response("off");
  const live = st.mode === "live";
  const h = hourKST();
  if (h < 8 || h >= 21) return new Response("quiet hours");
  // 2026-12-04 로터스 "네, 넣어 줘": 한 번에 한 회차만. 9시 회차가 1분을 넘기면 다음 회차가 겹쳐 같은 손님에게 2~3통 나갔음(12-03·12-04).
  //   잠금은 5분 뒤 저절로 풀림(회차가 중간에 끊겨도). 되돌리기 = 보관/sms-engine_2026-12-04_before_lock.ts
  const { data: gotLock, error: lockErr } = await sb.rpc("engine_try_lock", { p_secs: 300 });
  if (gotLock !== true) return new Response(lockErr ? "lock-error: " + lockErr.message : "busy: previous run still going");
  try {

  const today = ymd(new Date());
  const daily = h >= 9 && st.daily_done_date !== today;
  const tests = String(st.test_to || "").split(/[,\s]+/).map(digits).filter(Boolean);

  const [custs, { data: tpl }, { data: tms }, recent, { data: autoSteps }, { data: autoJs }] = await Promise.all([
    readAll("customers", () => sb.from("customers").select("id,customer_no,name,phone,tm,result_code,consent,sms_stopped,sms_log,received_at,check_status,blood_flow_score,vessel_score,answers_a,answers_b,sub_group,trial_status,trial_applied_at,trial_pay_method,trial_product,trial_paid,trial_shipped,trial_shipped_at,trial_tracking_no,trial_checked_at,purchase_confirmed_at,purchase_thanked_at,purchase_shipped_at,purchase_ship_ref,consult_requested_at,consult_done_at,recheck_at,recheck_count,recheck_blood_flow_score,recheck_vessel_score,recheck2_blood_flow_score,recheck2_vessel_score,recheck3_blood_flow_score,recheck3_vessel_score,recheck4_blood_flow_score,recheck4_vessel_score,recheck5_blood_flow_score,recheck5_vessel_score,recheck6_blood_flow_score,recheck6_vessel_score,momse,check_page,check_extra,start_stage,created_at"), "id"),
    sb.from("sms_templates").select("key,body,status"),
    sb.from("tm_profiles").select("name,phone,active,bank_name,bank_account,bank_holder"),
    readAll("sms_outbox", () => sb.from("sms_outbox").select("customer_id,key,created_at,mode").gte("created_at", new Date(Date.now() - 40 * DAY).toISOString()), "id"),
    sb.from("auto_steps").select("journey,key,day,send_hour,title,page_url,body,status,kind,builtin,hidden"),   // 2026-11-29 [자동 문자]
    sb.from("auto_journeys").select("key,settings"),
  ]);
  const STEP: Record<string, Row> = {};
  if (DD0_ON) {   // 2026-12-13 DD0: /dd0/을 연 손님(오류 나면 1시간 규칙만)
    const { data: ev } = await sb.from("page_events").select("customer_no").eq("page", "dd0").eq("event", "open").gte("created_at", DD0_START).limit(5000);
    DD0_OPEN = new Set((ev || []).map((x: Row) => String(x.customer_no || "")));
  }
  (autoSteps || []).forEach((x: Row) => { STEP[x.key] = x; });
  TL_ON = TL_KEYS.every((k) => !!(STEP[k] && STEP[k].status === "켬" && !STEP[k].hidden && String(STEP[k].body || "").trim()));   // v101
  HDD0_ON = !!(STEP["hdd0"] && STEP["hdd0"].status === "켬" && !STEP["hdd0"].hidden && String(STEP["hdd0"].body || "").trim());   // v100
  const stepsOf = (j: string) => (autoSteps || []).filter((x: Row) => x.journey === j);
  const offKeys = (autoSteps || []).filter((x: Row) => x.builtin && (x.status !== "켬" || x.hidden)).map((x: Row) => String(x.key));   // 끈 기본 단계는 건너뜀
  const dormSet = ((autoJs || []).find((x: Row) => x.key === "dormant") || {}).settings || {};
  // 2026-12-02 이어 보기: sms_settings.hm_resume 'off'|'shadow'(기록만)|'live'. 실제 발송은 엔진 전체가 live이고 이 값도 live일 때만
  const hrMode = String(st.hm_resume || "off"), hrLive = live && hrMode === "live";
  HM_LETTER = String(st.hm_letter || "off") === "live";   // 2026-12-07 운세 손님 상담사 편지 스위치
  const HR: Record<string, string> = {};
  if (hrMode === "shadow" || hrMode === "live") { const hr = await readAll("hm_resume_list", () => sb.rpc("hm_resume_list"), "id").catch(() => [] as Row[]); hr.forEach((x: Row) => { if (x.code) HR[String(x.id)] = String(x.code); }); }
  const T: Record<string, string> = {};
  (tpl || []).forEach((x: Row) => { if (x.status === "승인") T[x.key] = x.body; });
  const tel: Record<string, string> = {};
  (tms || []).forEach((x: Row) => { if (x.active && x.phone) tel[x.name] = x.phone; });
  TMBANK = {}; (tms || []).forEach((x: Row) => { if (x.active && String(x.bank_account || "").trim()) TMBANK[String(x.name).trim()] = x; });   // 2026-11-29 계좌 = 상담사 표
  const sentBy: Record<string, Row[]> = {};
  (recent || []).forEach((x: Row) => { if ((live && x.mode === "live") || (!live && x.mode === "shadow")) (sentBy[x.customer_id] ||= []).push(x); });
  const allBy: Record<string, Row[]> = {};   // 2026-12-02 이어 보기: 기록만(shadow) 모드에서도 같은 문자를 두 번 기록하지 않게
  (recent || []).forEach((x: Row) => { (allBy[x.customer_id] ||= []).push(x); });

  // 2026-12-05 한진 배송완료 → 1일차 (위 hanjinDone 설명). 9시 첫 회차와 매시 0·30분(8~20시)
  const hjInfo: string[] = [];
  if (daily || (h <= 20 && new Date().getUTCMinutes() % 30 === 0)) {
    const sa = st.start_after ? Date.parse(st.start_after) : NaN;
    const cand = (custs || []).filter((c: Row) => c.trial_shipped === true && hmPay(c) &&
      (isNaN(sa) || (c.created_at && Date.parse(c.created_at) >= sa)) &&
      digits(c.trial_tracking_no).length >= 10 && !((c.check_extra || {}) as Row).delivered_at &&
      daysSince(c.trial_shipped_at) >= 0 && daysSince(c.trial_shipped_at) <= 10).slice(0, 20);
    for (const c of cand) {
      const x: Row = { ...((c.check_extra || {}) as Row) };
      const no = digits(c.trial_tracking_no);
      const dn = Array.from(new Set([...sentKeys(c.sms_log), ...(sentBy[c.id] || []).map((y) => y.key)]));
      const r = await hanjinDone(no);
      let ch = false;
      if (r.at) {
        x.delivered_at = r.at; ch = true;
        if (!x.trial_day1 && !HM_TRIAL_KEYS.some((k) => dn.includes(k))) { x.trial_day1 = nextYmd(r.at.slice(0, 10)); x.trial_day1_by = "한진 배송완료"; }
        hjInfo.push(`${c.customer_no}:완료 ${r.at.slice(5, 16).replace("T", " ")}${x.trial_day1_by === "한진 배송완료" && x.trial_day1 ? " → 1일차 " + x.trial_day1 : ""}`);
      } else {
        const last = r.ok ? "진행" : "조회실패";
        if (x.hanjin_last !== last) { x.hanjin_last = last; ch = true; }
        hjInfo.push(`${c.customer_no}:${last}`);
        if (daily && !x.trial_day1 && !HM_TRIAL_KEYS.some((k) => dn.includes(k)) && daysSince(c.trial_shipped_at) >= HJ_WAIT_DAYS) {
          x.trial_day1 = today; x.trial_day1_by = r.ok ? "도착 기록 없음(4일째)" : "한진 조회 실패(4일째)"; ch = true;
          await tgOwner(`📦 체험 택배 확인 필요\n${maskName(c.name)}님 (송장 ${no})\n${r.ok ? "한진에 아직 '배송완료'가 없습니다" : "한진 배송조회를 읽지 못했습니다"} — 발송 표시 ${daysSince(c.trial_shipped_at)}일째.\n체험 편지는 오늘(${today})을 1일차로 시작합니다.`);
        }
      }
      if (ch) { await sb.from("customers").update({ check_extra: x }).eq("id", c.id); c.check_extra = x; }
    }
  }

  const plan: { c: Row; key: string; dry?: boolean }[] = [];
  // 2026-11-29 로터스: "내용이 다 바뀌었기 때문에 이 사람들은 더 이상 문자가 안 나가야 돼. 새로 들어온 사람에게만" —
  //   sms_settings.start_after 가 있으면 그 시각 이후 CRM에 들어온 손님(created_at)만 자동 문자를 받음
  const startAfter = st.start_after ? Date.parse(st.start_after) : NaN;
  for (const c of custs || []) {
    if (!isNaN(startAfter) && !(c.created_at && Date.parse(c.created_at) >= startAfter)) continue;
    const mine = sentBy[c.id] || [];
    const done = Array.from(new Set([...sentKeys(c.sms_log), ...mine.map((x) => x.key)]));
    const sentToday = sentTodayIn(String(c.sms_log || "").split(/[\s,]+/).filter((x) => !/^(hmpay|tview|rc|consult|consult_miss)@/.test(x)).join(", ")) ||   // 2026-12-05 hmpay(0일차)는 그날 편지를 막지 않음 · 2026-12-10 로터스 "네, 고쳐 줘": tview 등도 아래 mine 셈과 같게 빼기(8시 tview가 9시 D0S를 막았음)
      mine.some((x) => ymd(new Date(x.created_at)) === today && !["rc", "consult", "consult_miss", "tview", "hmpay"].includes(x.key));
    const helpTel = tel[c.tm] || "";
    let key: string | null;
    const st0 = stageOf(c);
    const doneX = Array.from(new Set([...done, ...offKeys]));   // 2026-11-29 끈 기본 단계 = 받은 것처럼 건너뜀(기록은 안 남김)
    if (isHm(c) && st0 === 2 && HM_LETTER && (done.includes("hm0") || daysSince(c.received_at) >= 1)) key = hmLeadKey(c, daily, doneX, sentToday);   // 2026-12-07 운세 손님 1일차부터 상담사 편지
    else if (isHm(c) && st0 === 2) key = stepKey(c, stepsOf("hm"), c.received_at, done, sentToday);   // 혈맥 운세 손님: 체험 신청 전에는 [자동 문자] 단계만
    // 2026-12-05 로터스: 입금·발송이 한꺼번에 채워져(판매자 주문·공급사 발주서) 0일차를 건너뛴 혈맥 세트 손님 → 체험 기간(5일차까지) 안이면 hmpay 먼저
    else if (st0 === 5 && hmPay(c) && STEP["hmpay"] && STEP["hmpay"].status === "켬" && !STEP["hmpay"].hidden && c.sms_stopped !== true && c.consent === true &&
      c.result_code && digits(c.phone).length >= 10 && !done.includes("hmpay") && trialDayOf(c) <= HM_TRIAL_KEYS.length) key = "hmpay";
    else if (st0 === 5 && hmPay(c) && hmTrialOn(STEP)) key = hmTrialKey(c, STEP, done, daily, sentToday);   // 2026-12-02 혈맥 세트 체험 중: 옛 t0~t3 대신 ht1~ht5만
    // 2026-12-02 발견: 옛 pay를 '끔'으로 두면 dueKey가 pay를 건너뛰어 아래 hmpay 바꿔 끼우기가 안 됨 → 혈맥 세트 입금 확인은 여기서 바로
    else if (st0 === 4 && hmPay(c) && STEP["hmpay"] && STEP["hmpay"].status === "켬" && !STEP["hmpay"].hidden && c.sms_stopped !== true &&
      c.result_code && digits(c.phone).length >= 10) key = (done.includes("hmpay") || done.includes("pay")) ? null : "hmpay";
    else {
      key = dueKey(c, daily, doneX, sentToday, helpTel);
      if (!key && daily) key = dueKey(c, false, doneX, sentToday, helpTel);
      // 2026-11-29 혈맥 세트 손님: 입금 확인 문자(pay) 대신 [자동 문자] hmpay('켬'일 때만, 끄면 예전 pay 그대로)
      const hp = STEP["hmpay"];
      if (key === "pay" && hmPay(c) && hp && hp.status === "켬" && !hp.hidden) key = done.includes("hmpay") ? null : "hmpay";
      if (key && offKeys.includes(key)) key = null;
      // 그 여정에 CRM에서 넣은 단계
      if (!key && c.sms_stopped !== true) {
        if (st0 === 3) key = stepKey(c, stepsOf("bank"), c.trial_applied_at, done, sentToday);
        else if (st0 === 5) key = stepKey(c, stepsOf("trial"), c.trial_shipped_at, done, sentToday);
        else if (st0 === 7) key = stepKey(c, stepsOf("buy"), c.purchase_shipped_at, done, sentToday);
      }
    }
    // 휴면 (다른 문자가 없을 때만)
    if (!key && !sentToday && c.sms_stopped !== true && !directQuiet(c)) { const da = dormantAnchor(c, dormSet); if (da) key = stepKey(c, stepsOf("dormant"), da, done, sentToday); }
    // 상담 신청: CRM에서 넣은 단계(시간 단위, 상담 끝 표시 전까지)
    if (!key && c.consult_requested_at && (!c.consult_done_at || Date.parse(c.consult_done_at) < Date.parse(c.consult_requested_at))) {
      const ck = stepKey(c, stepsOf("consult"), c.consult_requested_at, done.filter((x) => !["consult", "consult_miss"].includes(x)), false, "hour");
      if (ck) plan.push({ c, key: ck });
    }
    if (key) plan.push({ c, key });
    // 체험 페이지 열고 10분 안에 신청 안 함 → tview 1회 (시트 체험이탈리마인드와 같음)
    if (!key && c.trial_checked_at && (directView(c) ? stageOf(c) < 3 : (stageOf(c) === 2 && !directQuiet(c) && c.result_code)) && digits(c.phone).length >= 10 && c.sms_stopped !== true &&   // v99 바로 체험 30초 독자
        Date.now() - Date.parse(c.trial_checked_at) >= 10 * 60000 && Date.now() - Date.parse(c.trial_checked_at) < DAY &&   // 2026-10-19: 하루 지난 열람엔 안 보냄
        !done.includes("tview")) plan.push({ c, key: "tview" });
    // 재체크 결과 rc: 재체크 후 하루 안, 수신동의, 그 재체크 뒤로 rc를 아직 안 보냈으면 (시트 recheckSms_와 같음)
    if (c.recheck_at && !isHm(c) && c.consent === true && c.sms_stopped !== true && c.result_code && digits(c.phone).length >= 10 &&   // 2026-12-02 로터스 "rc 막기": 혈맥 운세 손님(check_page hyeolmaek-2027)에게는 혈관체크용 재체크 결과 문자 안 보냄
        Date.now() - Date.parse(c.recheck_at) < DAY && !mine.some((x) => x.key === "rc" && Date.parse(x.created_at) >= Date.parse(c.recheck_at)) &&
        !String(c.sms_log || "").includes("rc@" + md(new Date(c.recheck_at)))) plan.push({ c, key: "rc" });
    // 상담신청 접수 문자 consult: 요청 뒤로 아직 안 보냈으면 1회 (하루 안)
    const reqAt = c.consult_requested_at ? Date.parse(c.consult_requested_at) : NaN;
    if (!isNaN(reqAt) && Date.now() - reqAt < DAY && c.sms_stopped !== true && digits(c.phone).length >= 10 &&
        (!c.consult_done_at || Date.parse(c.consult_done_at) < reqAt) &&
        !mine.some((x) => x.key === "consult" && Date.parse(x.created_at) >= reqAt) &&
        !String(c.sms_log || "").includes("consult@" + md(new Date(reqAt))) && !offKeys.includes("consult")) plan.push({ c, key: "consult" });
    // 상담신청 3시간 지나도 통화함 처리가 없으면 consult_miss 1회 (승인 템플릿 v1)
    const pending = c.consult_requested_at && (!c.consult_done_at || Date.parse(c.consult_done_at) < Date.parse(c.consult_requested_at));
    if (pending && Date.now() - Date.parse(c.consult_requested_at) >= 3 * 3600000 &&
        !mine.some((x) => x.key === "consult_miss" && Date.parse(x.created_at) > Date.parse(c.consult_requested_at)) && !offKeys.includes("consult_miss")) plan.push({ c, key: "consult_miss" });
    // 2026-12-02 혈맥 운세 이어 보기 — 시작하고 결과를 안 본 분(명단 코드 있는 분만), 하루 한 번 9시 회차에
    if (HR[String(c.id)] && daily && c.check_status !== "완료" && c.consent === true && c.sms_stopped !== true && digits(c.phone).length >= 10) {
      const hp = ((c.check_extra || {}) as Row).hm_partial || {}, k = daysSince(hp.at || null), md0 = hrLive ? "live" : "shadow";
      const had = (kk: string) => (allBy[c.id] || []).some((x) => x.key === kk && x.mode === md0) || String(c.sms_log || "").includes(kk + "@");
      const hk = k === 1 && !had("hm_resume1") ? "hm_resume1" : (k >= 3 && k <= 6 && !had("hm_resume2") ? "hm_resume2" : null);
      if (hk) { c.__hmcode = HR[String(c.id)]; plan.push({ c, key: hk, dry: !hrLive }); }
    }
  }

  // 2026-12-02 혈맥 운세 링크를 열고 시작 안 한 명단 손님(고객관리에 아직 없음) — 9시 회차에 한 번. sms_settings.hm_open 'off'|'shadow'|'live'
  const hoMode = String(st.hm_open || "off"), hoLive = live && hoMode === "live";
  if (daily && (hoMode === "shadow" || hoMode === "live")) {
    const ho = await readAll("hm_open_list", () => sb.rpc("hm_open_list", { p_mode: hoLive ? "live" : "shadow" }), "contact_id").catch(() => [] as Row[]);   // 이어 보기·명단 함수는 오류 나도 예전처럼 건너뜀(함수가 이미 보낸 사람을 뺌)
    for (const x of ho || []) {
      const ph = digits(x.phone); if (ph.length < 10 || !x.code) continue;
      const owner = String(x.owner || "").trim(), tm = tel[owner] ? owner : (tel["박김윤"] ? "박김윤" : owner);
      plan.push({ c: { id: null, customer_no: "ph:" + ph, name: x.name, phone: ph, tm, __hmopen: x.code } as Row, key: "hm_open1", dry: !hoLive });
    }
  }

  let sent = 0; const fails: string[] = [];
  for (const { c, key, dry } of plan) {
    const to = digits(c.phone);
    if (tests.length && !tests.includes(to)) continue;
    const on = (k: string) => !!(STEP[k] && STEP[k].status === "켬" && !STEP[k].hidden);
    // 2026-12-13 로터스 "네, 바꿔": 맥압 손님(혈관체크 안 함)의 첫 편지 d0 = 점수 없는 DD0 문자 'mkdd0'(/dd0/). 기록은 그대로 d0, 다음 날 d1(DD1)부터 같음.
    //   되돌리기 = [자동 문자]에서 mkdd0 끄기(그러면 옛 /care-d0/ 문자) 또는 보관/sms-engine_2026-12-13_before_mkdd0.ts
       // v90 2026-12-13: 체크를 마치고 점수가 있는 손님은 들어온 곳·날짜와 상관없이 첫 편지 = DD0. 되돌리기 = 보관/sms-engine_2026-12-13_before_dd0-all.ts
    const ddScored = checked(c) && c.blood_flow_score != null && c.vessel_score != null;
    const sx = (key === "d0" && (ddLead(c) || ddScored) && on("dd0")) ? STEP["dd0"]
      : (key === "d0" && String(c.check_page || "") === "maekap" && !checked(c) && on("mkdd0")) ? STEP["mkdd0"]
      : (key === "d0" && directLead(c) && on("hdd0")) ? STEP["hdd0"] : STEP[key];   // 2026-12-13 DD0 · v100 바로 체험 DD0
    let text = sx && String(sx.body || "").trim() ? await customText(c, sx, tel[c.tm] || "") : await buildText(key, c, T, tel[c.tm] || "");   // 2026-11-29 내 문구가 있으면 그 문구
    if (text === null) { fails.push(`${c.customer_no}:${key}:wait-bank`); continue; }   // 계좌 확인 대기 — 기록 없이 다음 회차에 다시
        // v91 2026-12-13 로터스 "망설임에 답하는 첫 줄": 체험 페이지를 보고 아직 신청 안 한 손님의 편지 문자(1~7일차) — 머리 줄 바로 아래 두 줄
    if (/^(d[1-7]|mk_d[1-7])$/.test(key) && c.trial_checked_at && stageOf(c) === 2 && text.includes("\n")) {
      const i = text.indexOf("\n");
      text = text.slice(0, i + 1) + HESITATE_LINES + "\n\n" + text.slice(i + 1);
    }
    const masked = to.replace(/(\d{3})\d+(\d{4})/, "$1-****-$2");
    let ok: boolean | null = null, err = "";
    if (live && !dry) {
      try {
        if (c.result_code) /* 복제본: 팀 워드프레스 캐시 데우기 없음 */
        const r = await fetch(`${RELAY_SITE}/wp-json/eno/v1/sms`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: Deno.env.get("RELAY_TOKEN") || "", messages: [{ to, text, title: stepTitle(sx, c), sender: digits(tel[c.tm] || "") }] }),   // 2026-11-02 (다른 세션 f7c8140에서 합침): 담당 상담사 번호로 발신(중계가 등록된 번호만 쓰고, 아니면 기본 번호)
        });
        const b = await r.json().catch(() => ({}));
        ok = r.ok && b.ok !== false && !(b.failed || []).map(String).includes(to);
        if (!ok) err = String(b.error || (b.errors || []).join(" / ") || r.status);
      } catch (e) { ok = false; err = String(e); }
      if (ok) {
        const upd: Row = { sms_log: (c.sms_log ? c.sms_log + ", " : "") + `${key}@${md(new Date())}` };
        if (key === "buy" || key === "rebuy") upd.purchase_thanked_at = new Date().toISOString();
        if (c.id) await sb.from("customers").update(upd).eq("id", c.id);   // 2026-12-02 명단 손님(hm_open1)은 고객관리 기록이 없음
        sent++;
      } else fails.push(`${c.customer_no}:${key}`);
    }
    await sb.from("sms_outbox").insert({ mode: live && !dry ? "live" : "shadow", customer_id: c.id, customer_no: c.customer_no, name: c.name, to_masked: masked, key, text, ok, error: err || null });
  }
  if (daily && (!live || !fails.length)) await sb.from("sms_settings").update({ daily_done_date: today, updated_at: new Date().toISOString() }).eq("id", 1);
  return new Response(JSON.stringify({ mode: st.mode, daily, planned: plan.length, sent, fails, hanjin: hjInfo }), { headers: { "Content-Type": "application/json" } });
  } finally { try { await sb.rpc("engine_unlock"); } catch (_) { /* 5분 뒤 저절로 풀림 */ } }   // 2026-12-04 잠금 풀기
});