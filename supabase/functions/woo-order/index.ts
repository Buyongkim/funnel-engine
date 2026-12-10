// enohealth.co.kr 우커머스 웹후크 → orders (2026-12-10)
// 우커머스 [설정 → 고급 → 웹후크] 주문 생성·주문 업데이트 두 개가 이 주소로 보낸다.
// 비밀값(Edge Function Secrets): WOO_SECRET = 웹후크 화면의 '비밀' 값. 서명(X-WC-Webhook-Signature)이 맞을 때만 받는다.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

async function sign(secret: string, body: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)));
  return btoa(String.fromCharCode(...s));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  const raw = await req.text();
  if (/^webhook_id=\d+$/.test(raw.trim())) return new Response("pong");   // 웹후크 저장할 때 오는 시험 호출
  const secret = Deno.env.get("WOO_SECRET");
  if (!secret) return new Response("no secret", { status: 500 });
  const got = req.headers.get("x-wc-webhook-signature") || "";
  if (got !== await sign(secret, raw)) return new Response("bad signature", { status: 401 });
  let o: Record<string, unknown>;
  try { o = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await sb.rpc("fe_woo_order", { o });
  if (error) return new Response(JSON.stringify({ ok: false, error: error.message }), { status: 500 });
  return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
});
