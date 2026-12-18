// =====================================================================
// Supabase Edge Function: smart-endpoint (= 팀 intake 복제본, 2026-12-18)
// 팀 ENO2026 smart-endpoint v14를 newhealth.kr(funnel-engine)용으로 복제.
// 다른 점: 팀 구글시트(Apps Script)로 넘기는 부분을 뺌 — 손님 데이터는 내 Supabase에만 저장.
// 랜딩·체크·체험 페이지가 보내는 내용을 intake_upsert()로 저장 (담당·결과코드를 여기서 정함)
// "Verify JWT" 끔 (페이지가 로그인 없이 보내기 때문)
// =====================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SAVE_KINDS = ["lead", "check", "trial", "consult"];
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return new Response("POST only", { status: 405, headers: cors });

  const raw = await req.text();
  let p: Record<string, unknown> = {};
  try { p = JSON.parse(raw); } catch (_e) { /* ignore */ }

  const at = new Date().toISOString();
  const kind = String(p.kind || "check");

  // 체험 신청에서 휴대폰을 비우고 phone_from='lid'로 오면 손님번호·명단 코드의 등록 번호로 채움
  if (kind === "trial" && !String(p.phone ?? "").replace(/\D/g, "") && p.phone_from === "lid" && p.lid) {
    try {
      const sbf = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey());
      const lid = String(p.lid);
      let ph = "";
      const { data: c1 } = await sbf.from("customers").select("phone").eq("customer_no", lid).limit(1);
      if (c1 && c1[0]?.phone) ph = String(c1[0].phone);
      if (!ph) {
        const { data: al } = await sbf.from("lid_alias").select("customer_no").eq("new_lid", lid).limit(1);
        if (al && al[0]?.customer_no) {
          const { data: c2 } = await sbf.from("customers").select("phone").eq("customer_no", al[0].customer_no).limit(1);
          if (c2 && c2[0]?.phone) ph = String(c2[0].phone);
        }
      }
      if (!ph && typeof p.c === "string" && /^[A-Za-z0-9]{8}$/.test(p.c)) {
        const { data: ct } = await sbf.from("contacts").select("phone").eq("code", p.c).limit(1);
        if (ct && ct[0]?.phone) ph = String(ct[0].phone);
      }
      if (ph) p = { ...p, phone: ph };
      else console.log("phone_from=lid: 등록 번호를 못 찾음", lid);
    } catch (e) {
      console.log("phone_from=lid 예외:", String(e));
    }
  }

  // 체험 페이지 열람(kind 'trialView') → customers.trial_checked_at (처음 본 시각만, 신청한 손님은 안 적음)
  if (kind === "trialView" && typeof p.lid === "string" && /^[A-Za-z0-9_-]{4,40}$/.test(p.lid)) {
    try {
      const sbv = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey());
      let cno = String(p.lid);
      const { data: al } = await sbv.from("lid_alias").select("customer_no").eq("new_lid", cno).limit(1);
      if (al && al[0]?.customer_no) cno = String(al[0].customer_no);
      const { error: ev } = await sbv.from("customers").update({ trial_checked_at: at })
        .eq("customer_no", cno).is("trial_checked_at", null).is("trial_applied_at", null);
      if (ev) console.log("trialView 기록 실패:", ev.message);
    } catch (e) {
      console.log("trialView 예외:", String(e));
    }
  }

  // 차단 번호는 팀처럼 customers_block_phone 트리거가 막고 deleted_rows에 남김 (팀 원본의 차단 확인은 시트 전달용이라 뺌)
  if (SAVE_KINDS.includes(kind)) {
    try {
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey());
      const { error } = await sb.rpc("intake_upsert", { p: { ...p, at } });
      if (error) console.log("intake_upsert 실패:", error.message);
    } catch (e) {
      console.log("intake 예외:", String(e));
    }
  }

  return new Response("ok", { headers: { ...cors, "Content-Type": "text/plain" } });
});
