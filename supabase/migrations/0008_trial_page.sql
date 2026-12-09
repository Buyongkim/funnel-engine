-- 0008 체험 페이지(/trial/) — 2026-12-09
-- 1) pages 에 trial 줄  2) fe_track: 편지·문자 토큰으로 들어온 손님의 체험 페이지 열람·신청 버튼 기록
-- 되돌리기:
--   drop function if exists fe_track(text, text, text, jsonb);
--   delete from pages where product_id='eno-hyeolmaek' and slug='trial';
insert into pages (product_id, slug, kind, title) values ('eno-hyeolmaek','trial','trial','혈맥 세트 5일 체험')
on conflict (product_id, slug, variant) do nothing;

create or replace function fe_track(p_t text, p_page text, p_type text, p_data jsonb default '{}')
returns void language plpgsql security definer set search_path = public as $$
declare v_lead uuid; v_page bigint;
begin
  if p_t is null or p_t !~ '^[0-9a-f]{10}$' or p_type not in ('view','click')
     or length(coalesce(p_data,'{}')::text) > 1000 then return; end if;
  select id into v_lead from leads where token = p_t;
  if v_lead is null then return; end if;
  select id into v_page from pages where slug = p_page and variant = 'A' limit 1;
  insert into lead_events (lead_id, page_id, type, data) values (v_lead, v_page, p_type, coalesce(p_data,'{}'));
end $$;
revoke execute on function fe_track(text, text, text, jsonb) from public;
grant execute on function fe_track(text, text, text, jsonb) to anon, authenticated;
