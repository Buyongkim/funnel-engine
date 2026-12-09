-- 0004: 신청 뒤에 생기는 방문 기록(결과 화면 등)도 그 손님에게 바로 잇기 (2026-12-09 실행)
-- 되돌리기: 0003 의 fe_log_event 를 다시 실행, drop index lead_events_anon_idx;
create or replace function fe_log_event(p_anon_id text, p_page text, p_type text, p_data jsonb default '{}')
returns void language plpgsql security definer set search_path = public as $$
declare v_page bigint; v_lead uuid;
begin
  if p_anon_id is null or length(p_anon_id) > 64 or p_type is null or length(p_type) > 40
     or length(coalesce(p_data,'{}')::text) > 2000 then return; end if;
  select id into v_page from pages where slug = p_page and variant = 'A' limit 1;
  select lead_id into v_lead from lead_events where anon_id = p_anon_id and lead_id is not null
    order by id desc limit 1;   -- 이미 신청한 기기면 그 손님에게 바로 잇기
  insert into lead_events (lead_id, anon_id, page_id, type, data) values (v_lead, p_anon_id, v_page, p_type, coalesce(p_data,'{}'));
end $$;
create index if not exists lead_events_anon_idx on lead_events (anon_id) where anon_id is not null;
revoke execute on function fe_log_event(text, text, text, jsonb) from public;
grant execute on function fe_log_event(text, text, text, jsonb) to anon, authenticated;
