-- 0005: 3단계 편지·자동 문자 엔진 (2026-12-09 실행). 발송은 아직 없음 — 대기열(sms_outbox)에 쌓기까지만.
-- 모든 단계 '끔'(active=false), products.settings.sms_live=false. 켜는 것은 문구·발신번호 승인 뒤.
-- 되돌리기:
--   select cron.unschedule('fe-enqueue');
--   drop function if exists fe_enqueue_due(), fe_letter(text,text), fe_unsubscribe(text);
--   delete from sequence_steps; delete from sequences;
--   drop index if exists sms_outbox_once;
--   alter table sequence_steps drop column key, drop column title, drop column letter_path, drop column active;
--   alter table leads drop column token;
-- 전체 SQL은 Supabase 마이그레이션 기록(0005_sms_engine)과 같음. 아래가 그 원문.

create extension if not exists pg_cron;

alter table leads add column token text unique default substr(replace(gen_random_uuid()::text,'-',''),1,10);
update leads set token = substr(replace(gen_random_uuid()::text,'-',''),1,10) where token is null;
alter table leads alter column token set not null;

alter table sequence_steps add column key text, add column title text, add column letter_path text,
  add column active boolean not null default false;
create unique index on sequence_steps (sequence_id, key);
create unique index sms_outbox_once on sms_outbox (lead_id, step_id) where step_id is not null;

update products set settings = settings || jsonb_build_object(
  'site','https://newhealth.kr', 'sender_name','', 'optout_080','', 'sms_live', false)
where id = 'eno-hyeolmaek';

insert into sequences (product_id, name) values ('eno-hyeolmaek', '혈관체크 손님 D0~D7');
insert into sequence_steps (sequence_id, key, day_offset, send_hour, is_ad, title, letter_path, template)
select s.id, v.key, v.day, 9, true, v.title, '/letters/'||v.key||'/', '{제목}'||chr(10)||'{편지주소}'
from sequences s, (values
  ('d0',0,'{이름}님의 혈관체크 결과와 첫 편지'), ('d1',1,'{이름}님의 몸이 보내는 신호'),
  ('d2',2,'{이름}님의 혈관, 아프지 않아도'), ('3go',3,'{이름}님의 3고 한 번에 챙기기'),
  ('d3',4,'{이름}님의 혈관과 단삼의 비밀'), ('d4',5,'{이름}님의 가는 혈관 이야기'),
  ('d5',6,'{이름}님의 영양제가 그때뿐인 이유'), ('d6',7,'{이름}님의 가글과 산화질소'),
  ('d7',8,'{이름}님의 마지막 편지')) as v(key,day,title)
where s.product_id = 'eno-hyeolmaek';

create or replace function fe_enqueue_due() returns int
language plpgsql security definer set search_path = public as $$
declare
  v_now timestamp := now() at time zone 'Asia/Seoul';
  v_hour int := extract(hour from v_now);
  n int;
begin
  if v_hour < 8 or v_hour >= 21 then return 0; end if;   -- 밤 9시~아침 8시 금지
  insert into sms_outbox (lead_id, step_id, to_phone, body, is_ad, scheduled_at)
  select l.id, st.id, l.phone,
    case when st.is_ad then '(광고)' || coalesce(nullif(p.settings->>'sender_name',''),'') || chr(10) else '' end
    || replace(replace(replace(st.template,
         '{제목}', replace(coalesce(st.title,''), '{이름}', coalesce(l.name,'고객'))),
         '{이름}', coalesce(l.name,'고객')),
         '{편지주소}', (p.settings->>'site') || st.letter_path || '?t=' || l.token)
    || case when st.is_ad then chr(10) || '무료수신거부 ' || coalesce(p.settings->>'optout_080','') else '' end,
    st.is_ad, now()
  from sequence_steps st
  join sequences sq on sq.id = st.sequence_id and sq.active
  join products p on p.id = sq.product_id
  join leads l on l.product_id = sq.product_id
  where st.active
    and l.unsubscribed_at is null and l.stage <> 'stopped' and l.consent_sms_at is not null
    and (not st.is_ad or l.consent_ad_at is not null)
    and (v_now::date - (l.created_at at time zone 'Asia/Seoul')::date) between st.day_offset and st.day_offset + 1
    and (v_now::date - (l.created_at at time zone 'Asia/Seoul')::date > st.day_offset or v_hour >= st.send_hour)
    and not (st.condition ? 'stage_not' and st.condition->'stage_not' ? l.stage)
    and not exists (select 1 from sms_outbox o where o.lead_id = l.id and o.step_id = st.id)
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function fe_enqueue_due() from public, anon, authenticated;

create or replace function fe_letter(p_t text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l record; c record;
begin
  if p_t is null or p_t !~ '^[0-9a-f]{10}$' then return jsonb_build_object('ok',false); end if;
  select * into l from leads where token = p_t;
  if not found then return jsonb_build_object('ok',false); end if;
  select * into c from check_results where lead_id = l.id order by id desc limit 1;
  insert into lead_events (lead_id, type, data) values (l.id, 'letter_view', jsonb_build_object('key', left(p_key,20)));
  return jsonb_build_object('ok',true, 'name', l.name,
    'score_flow', c.score_flow, 'score_vessel', c.score_vessel, 'score', c.score, 'level', c.level,
    'type', c.check_type, 'bp_med', c.on_bp_med, 'answers', c.answers);
end $$;

create or replace function fe_unsubscribe(p_t text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_t is null or p_t !~ '^[0-9a-f]{10}$' then return jsonb_build_object('ok',false); end if;
  update leads set unsubscribed_at = coalesce(unsubscribed_at, now()), updated_at = now() where token = p_t;
  update sms_outbox set status = 'cancelled', result = '수신거부'
   where status = 'pending' and lead_id = (select id from leads where token = p_t);
  return jsonb_build_object('ok', found);
end $$;

revoke execute on function fe_letter(text,text), fe_unsubscribe(text) from public;
grant execute on function fe_letter(text,text), fe_unsubscribe(text) to anon, authenticated;

select cron.schedule('fe-enqueue', '*/10 * * * *', 'select public.fe_enqueue_due()');
