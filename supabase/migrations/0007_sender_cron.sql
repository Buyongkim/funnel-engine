-- 0007: 1분마다 발송기(sms-sender) 부르기 (2026-12-09 실행). RELAY_TOKEN 없거나 sms_live=false 면 아무것도 안 보냄.
-- 되돌리기: select cron.unschedule('fe-sms-sender');
select cron.schedule('fe-sms-sender', '* * * * *', $$
  select net.http_post(
    url := 'https://azbhmzpdkvmzpbgelazb.supabase.co/functions/v1/sms-sender',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-key',(select cron_key from public.fe_settings where id = 1)),
    body := '{}'::jsonb, timeout_milliseconds := 30000)
$$);
