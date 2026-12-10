-- 0009: enohealth.co.kr 우커머스 주문 → orders (2026-12-10)
-- 우커머스 웹후크 → Edge Function woo-order(서명 확인) → fe_woo_order(주문 1건 JSON)
-- 손님은 결제 전화번호로 찾고, 없으면 새로 만든다(문자 동의 없음 = 자동 문자 안 감).
-- 되돌리기:
--   drop function if exists fe_woo_order(jsonb);
--   alter table orders drop column woo_id, drop column woo_status, drop column updated_at;
alter table orders add column woo_id bigint unique, add column woo_status text, add column updated_at timestamptz not null default now();

create or replace function fe_woo_order(o jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_prod text := 'eno-hyeolmaek';
  v_phone text := regexp_replace(coalesce(nullif(o->'billing'->>'phone',''), o->'shipping'->>'phone', ''), '\D', '', 'g');
  v_name text := nullif(trim(coalesce(o->'billing'->>'last_name','') || coalesce(o->'billing'->>'first_name','')), '');
  v_ws text := o->>'status';
  v_st text;
  v_kind text;
  v_lead uuid;
  v_id bigint;
begin
  if (o->>'id') is null then return jsonb_build_object('ok', false, 'error', 'no id'); end if;
  if v_phone like '82%' then v_phone := '0' || substr(v_phone, 3); end if;
  if length(v_phone) < 10 then return jsonb_build_object('ok', false, 'error', 'no phone'); end if;
  v_st := case v_ws when 'processing' then 'paid' when 'completed' then 'done'
                    when 'cancelled' then 'cancelled' when 'failed' then 'cancelled'
                    when 'refunded' then 'refunded' else 'requested' end;
  v_kind := case when exists (select 1 from jsonb_array_elements(coalesce(o->'line_items','[]')) li
                               where (li->>'product_id') = '1046') then 'trial' else 'purchase' end;

  insert into leads (product_id, name, phone) values (v_prod, v_name, v_phone)
  on conflict (product_id, phone) do update set name = coalesce(leads.name, excluded.name)
  returning id into v_lead;

  insert into orders (lead_id, product_id, kind, items, amount, pay_method, paid_at, status,
                      ship_name, ship_phone, ship_address, woo_id, woo_status, created_at, updated_at)
  values (v_lead, v_prod, v_kind,
    (select coalesce(jsonb_agg(jsonb_build_object('id', li->'product_id', 'name', li->>'name',
        'qty', li->'quantity', 'total', li->>'total')), '[]') from jsonb_array_elements(coalesce(o->'line_items','[]')) li),
    round(coalesce(nullif(o->>'total',''),'0')::numeric)::int,
    nullif(o->>'payment_method_title',''),
    case when nullif(o->>'date_paid_gmt','') is not null then ((o->>'date_paid_gmt') || 'Z')::timestamptz end,
    v_st,
    nullif(trim(coalesce(o->'shipping'->>'last_name','') || coalesce(o->'shipping'->>'first_name','')), ''),
    nullif(regexp_replace(coalesce(o->'shipping'->>'phone',''), '\D', '', 'g'), ''),
    nullif(trim(concat_ws(' ', nullif(o->'shipping'->>'postcode',''), nullif(o->'shipping'->>'address_1',''),
                          nullif(o->'shipping'->>'address_2',''))), ''),
    (o->>'id')::bigint, v_ws,
    coalesce(((nullif(o->>'date_created_gmt','')) || 'Z')::timestamptz, now()), now())
  on conflict (woo_id) do update set
    items = excluded.items, amount = excluded.amount, pay_method = excluded.pay_method,
    paid_at = coalesce(excluded.paid_at, orders.paid_at), woo_status = excluded.woo_status,
    -- CRM에서 '발송함'으로 바꾼 것은 우커머스가 아직 처리중이어도 되돌리지 않는다
    status = case when orders.status = 'shipped' and excluded.status in ('paid','requested') then orders.status else excluded.status end,
    ship_name = excluded.ship_name, ship_phone = excluded.ship_phone, ship_address = excluded.ship_address,
    updated_at = now()
  returning id into v_id;

  if v_st in ('paid','done') then
    update leads set stage = case when v_kind = 'trial' and stage in ('new','checked') then 'trial'
                                  when v_kind = 'purchase' then 'bought' else stage end,
                     updated_at = now()
    where id = v_lead and stage <> 'stopped';
  end if;
  insert into lead_events (lead_id, type, data)
  values (v_lead, 'order', jsonb_build_object('woo_id', (o->>'id')::bigint, 'status', v_ws, 'kind', v_kind, 'amount', o->>'total'));
  return jsonb_build_object('ok', true, 'order', v_id, 'lead', v_lead, 'status', v_st);
end $$;
revoke execute on function fe_woo_order(jsonb) from public, anon, authenticated;
