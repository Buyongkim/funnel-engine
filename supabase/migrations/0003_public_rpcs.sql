-- 0003: 손님 페이지용 창구(RPC). 손님(anon)은 표에 직접 닿지 않고 이 두 함수만 부른다. (2026-12-09 실행)
-- 혈관체크는 점수가 둘(혈류 a·혈관 b, 원점수 0~100, 높을수록 나쁨). raw_score = 둘 중 큰 값
-- 되돌리기:
--   drop function if exists fe_submit_check(jsonb), fe_log_event(text,text,text,jsonb);
--   delete from pages where product_id='eno-hyeolmaek' and slug='bloodcheck';
--   alter table check_results drop column score_flow, drop column score_vessel, drop column check_type;
alter table check_results add column score_flow int, add column score_vessel int, add column check_type text;

insert into pages (product_id, slug, kind, title) values ('eno-hyeolmaek','bloodcheck','check','혈관체크');

-- 1) 체크 결과 + 손님 저장
create or replace function fe_submit_check(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_product text := coalesce(p->>'product','eno-hyeolmaek');
  v_phone text := regexp_replace(coalesce(p->>'phone',''), '[^0-9]', '', 'g');
  v_name text := left(nullif(trim(p->>'name'),''), 30);
  v_page bigint;
  v_lead uuid;
  v_a int := least(100, greatest(0, coalesce((p->>'score_a')::int, 0)));
  v_b int := least(100, greatest(0, coalesce((p->>'score_b')::int, 0)));
  v_consent boolean := coalesce((p->>'consent')::boolean, false);
  v_mk boolean := coalesce((p->>'marketing')::boolean, false);
begin
  if v_phone !~ '^01[016789][0-9]{7,8}$' then
    return jsonb_build_object('ok', false, 'error', 'phone');
  end if;
  if not v_consent then
    return jsonb_build_object('ok', false, 'error', 'consent');
  end if;
  if not exists (select 1 from products where id = v_product and active) then
    return jsonb_build_object('ok', false, 'error', 'product');
  end if;
  if length(p::text) > 20000 then
    return jsonb_build_object('ok', false, 'error', 'size');
  end if;
  select id into v_page from pages where product_id = v_product and slug = coalesce(p->>'page','bloodcheck')
    and variant = coalesce(p->>'variant','A');

  insert into leads (product_id, name, phone, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
                     referrer, first_page_id, consent_sms_at, consent_ad_at, stage)
  values (v_product, v_name, v_phone,
          left(p->>'utm_source',100), left(p->>'utm_medium',100), left(p->>'utm_campaign',100),
          left(p->>'utm_content',100), left(p->>'utm_term',100), left(p->>'referrer',300),
          v_page, now(), case when v_mk then now() end, 'checked')
  on conflict (product_id, phone) do update set
    name = coalesce(excluded.name, leads.name),
    consent_sms_at = coalesce(leads.consent_sms_at, excluded.consent_sms_at),
    consent_ad_at = coalesce(leads.consent_ad_at, excluded.consent_ad_at),
    stage = case when leads.stage = 'new' then 'checked' else leads.stage end,
    updated_at = now()
  returning id into v_lead;   -- 첫 유입 광고 경로(utm)는 처음 값을 지킨다

  insert into check_results (lead_id, page_id, raw_score, score_flow, score_vessel, check_type, on_bp_med, answers)
  values (v_lead, v_page, greatest(v_a, v_b), v_a, v_b, left(p->>'type',20),
          case p->>'bp_med' when '예' then true when '아니오' then false end,
          coalesce(p->'answers','{}'::jsonb));

  insert into lead_events (lead_id, anon_id, page_id, type, data)
  values (v_lead, left(p->>'anon_id',64), v_page, 'submit', jsonb_build_object('a', v_a, 'b', v_b));

  -- 이름 모르던 방문 기록을 이 손님에게 잇기
  if p->>'anon_id' is not null then
    update lead_events set lead_id = v_lead where anon_id = left(p->>'anon_id',64) and lead_id is null;
  end if;

  return jsonb_build_object('ok', true, 'lead', v_lead);
end $$;

-- 2) 이름 모르는 방문 기록 (열람·문항 진행·단추) — 0004에서 고침
create or replace function fe_log_event(p_anon_id text, p_page text, p_type text, p_data jsonb default '{}')
returns void language plpgsql security definer set search_path = public as $$
declare v_page bigint;
begin
  if p_anon_id is null or length(p_anon_id) > 64 or p_type is null or length(p_type) > 40
     or length(coalesce(p_data,'{}')::text) > 2000 then return; end if;
  select id into v_page from pages where slug = p_page and variant = 'A' limit 1;
  insert into lead_events (anon_id, page_id, type, data) values (p_anon_id, v_page, p_type, coalesce(p_data,'{}'));
end $$;

revoke execute on function fe_submit_check(jsonb) from public;
revoke execute on function fe_log_event(text, text, text, jsonb) from public;
grant execute on function fe_submit_check(jsonb) to anon, authenticated;
grant execute on function fe_log_event(text, text, text, jsonb) to anon, authenticated;
