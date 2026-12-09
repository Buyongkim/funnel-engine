-- 0006: 발송기 설정 (2026-12-09 실행). fe_settings 는 정책 없는 잠긴 표(밖에서 못 읽음)
-- 되돌리기: drop function fe_claim_outbox(int), fe_mark_outbox(bigint,boolean,text,boolean); drop table fe_settings;
create extension if not exists pg_net;
create table fe_settings (
  id int primary key default 1 check (id = 1),
  cron_key text not null default encode(gen_random_bytes(24),'hex')
);
alter table fe_settings enable row level security;
revoke all on fe_settings from anon, authenticated;
insert into fe_settings default values;

update products set settings = settings || '{"sender_phone":"01097598289"}' where id = 'eno-hyeolmaek';

create or replace function fe_claim_outbox(p_limit int default 30) returns setof sms_outbox
language sql security definer set search_path = public as $$
  update sms_outbox o set status = 'sending', attempts = attempts + 1
  where o.id in (
    select o2.id from sms_outbox o2
    join leads l on l.id = o2.lead_id
    join products p on p.id = l.product_id
    where o2.status = 'pending' and o2.scheduled_at <= now()
      and coalesce((p.settings->>'sms_live')::boolean, false)
      and l.unsubscribed_at is null
    order by o2.scheduled_at limit p_limit for update of o2 skip locked)
  returning o.*;
$$;
create or replace function fe_mark_outbox(p_id bigint, p_ok boolean, p_result text, p_retry boolean)
returns void language sql security definer set search_path = public as $$
  update sms_outbox set
    status = case when p_ok then 'sent' when p_retry and attempts < 60 then 'pending' else 'failed' end,
    scheduled_at = case when not p_ok and p_retry then now() + interval '1 minute' else scheduled_at end,
    sent_at = case when p_ok then now() else sent_at end,
    result = left(p_result, 500)
  where id = p_id;
$$;
revoke execute on function fe_claim_outbox(int), fe_mark_outbox(bigint,boolean,text,boolean) from public, anon, authenticated;
