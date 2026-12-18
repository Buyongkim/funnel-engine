-- 0011 (2026-12-18) 로터스 "funnel-engine을 팀 구조로 바꿔서 시작해": 팀 CRM 완전 복제 준비.
-- 지금까지 만든 funnel-engine 엔진(손님·주문·문자 0건)을 지우지 않고 schema fe_old 로 옮겨 보관한다.
-- 그 뒤 public 에 팀(ENO2026) 구조를 복제한다(0012~).
-- 되돌리기(순서대로):
--   alter table fe_old.<표> set schema public;  (아래 표 전부)
--   alter function fe_old.<함수> set schema public; (아래 함수 전부)
--   select cron.schedule('fe-enqueue','*/10 * * * *','select public.fe_enqueue_due()');
--   select cron.schedule('fe-sms-sender','* * * * *', $$ select net.http_post(url := 'https://azbhmzpdkvmzpbgelazb.supabase.co/functions/v1/sms-sender',
--     headers := jsonb_build_object('Content-Type','application/json','x-cron-key',(select cron_key from public.fe_settings where id = 1)),
--     body := '{}'::jsonb, timeout_milliseconds := 30000) $$);
create schema if not exists fe_old;
select cron.unschedule('fe-enqueue');
select cron.unschedule('fe-sms-sender');
alter table public.bak_sequence_steps_20261218_kimyun set schema fe_old;
alter table public.lead_events set schema fe_old;
alter table public.consult_notes set schema fe_old;
alter table public.check_results set schema fe_old;
alter table public.shipments set schema fe_old;
alter table public.orders set schema fe_old;
alter table public.sms_outbox set schema fe_old;
alter table public.sequence_steps set schema fe_old;
alter table public.sequences set schema fe_old;
alter table public.leads set schema fe_old;
alter table public.pages set schema fe_old;
alter table public.products set schema fe_old;
alter table public.fe_settings set schema fe_old;
alter table public.staff set schema fe_old;
alter function public.fe_claim_outbox(integer) set schema fe_old;
alter function public.fe_enqueue_due() set schema fe_old;
alter function public.fe_letter(text, text) set schema fe_old;
alter function public.fe_log_event(text, text, text, jsonb) set schema fe_old;
alter function public.fe_mark_outbox(bigint, boolean, text, boolean) set schema fe_old;
alter function public.fe_submit_check(jsonb) set schema fe_old;
alter function public.fe_track(text, text, text, jsonb) set schema fe_old;
alter function public.fe_unsubscribe(text) set schema fe_old;
alter function public.fe_woo_order(jsonb) set schema fe_old;
alter function public.is_admin() set schema fe_old;
alter function public.is_staff() set schema fe_old;
