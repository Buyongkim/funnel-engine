-- funnel-engine 1단계 뼈대 (초안 2026-12-09)
-- 원칙: 모든 표는 RLS 잠금. 손님(익명)은 표에 직접 닿지 않고, 2단계에서 만들 함수(RPC)로만 저장한다.
-- 되돌리기: supabase/migrations/0001_init_undo.sql

create extension if not exists pgcrypto;

-- 직원 (관리자·상담사). auth.users와 1:1
create table staff (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  role text not null default 'consultant' check (role in ('admin','consultant')),
  phone text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create or replace function is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from staff where id = auth.uid() and active)
$$;
create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from staff where id = auth.uid() and active and role = 'admin')
$$;

-- 제품 (제품마다 바뀌는 것은 여기와 products/ 설정에)
create table products (
  id text primary key,                 -- 예: 'eno-hyeolmaek'
  name text not null,
  trial jsonb not null default '{}',   -- 체험 구성·가격
  settings jsonb not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 페이지 (랜딩·체크·편지·체험·구매), variant = A/B
create table pages (
  id bigint generated always as identity primary key,
  product_id text not null references products(id),
  slug text not null,
  kind text not null check (kind in ('landing','check','letter','trial','buy','other')),
  variant text not null default 'A',
  title text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (product_id, slug, variant)
);

-- 손님
create table leads (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references products(id),
  name text,
  phone text not null,                 -- 숫자만 01012345678
  gender text check (gender in ('M','F')),
  birth_year int,
  -- 첫 유입 광고 경로
  utm_source text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  referrer text,
  first_page_id bigint references pages(id),
  -- 동의·수신거부
  consent_sms_at timestamptz,          -- 정보 문자 동의
  consent_ad_at timestamptz,           -- 광고 문자 동의
  unsubscribed_at timestamptz,         -- 무료수신거부
  -- 상담
  assigned_to uuid references staff(id),
  stage text not null default 'new' check (stage in ('new','checked','trial','bought','stopped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (product_id, phone)
);
create index on leads (assigned_to);
create index on leads (utm_source, utm_campaign);

-- 손님 행동 (열람·답·클릭). 이름 모르는 방문도 anon_id로 남김
create table lead_events (
  id bigint generated always as identity primary key,
  lead_id uuid references leads(id) on delete cascade,
  anon_id text,
  page_id bigint references pages(id),
  type text not null,                  -- view, answer, click, submit ...
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on lead_events (lead_id, created_at);

-- 체크 결과. 보이는 점수 = 100 - 원점수(최소 5), 64↑양호 · 33~63주의 · 32↓우려
create table check_results (
  id bigint generated always as identity primary key,
  lead_id uuid not null references leads(id) on delete cascade,
  page_id bigint references pages(id),
  raw_score int not null,
  score int generated always as (greatest(5, 100 - raw_score)) stored,
  level text generated always as (
    case when greatest(5, 100 - raw_score) >= 64 then '양호'
         when greatest(5, 100 - raw_score) >= 33 then '주의'
         else '우려' end) stored,
  on_bp_med boolean,
  answers jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- 문자·편지 순서표
create table sequences (
  id bigint generated always as identity primary key,
  product_id text not null references products(id),
  name text not null,
  active boolean not null default true
);
create table sequence_steps (
  id bigint generated always as identity primary key,
  sequence_id bigint not null references sequences(id) on delete cascade,
  day_offset int not null,             -- D0 = 0
  send_hour int not null default 10 check (send_hour between 8 and 20),
  is_ad boolean not null default false,
  template text not null,              -- {이름}, {점수}, {편지주소} 같은 자리표시
  letter_page_id bigint references pages(id),
  condition jsonb not null default '{}', -- 예: {"stage_not":["bought"]}
  unique (sequence_id, day_offset)
);

-- 보낼 문자 대기열·결과
create table sms_outbox (
  id bigint generated always as identity primary key,
  lead_id uuid references leads(id) on delete set null,
  step_id bigint references sequence_steps(id),
  to_phone text not null,
  body text not null,
  is_ad boolean not null default false,
  scheduled_at timestamptz not null default now(),
  status text not null default 'pending'
    check (status in ('pending','sending','sent','failed','cancelled')),
  attempts int not null default 0,
  result text,                         -- 알리고 응답 원문
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index on sms_outbox (status, scheduled_at);

-- 상담 기록
create table consult_notes (
  id bigint generated always as identity primary key,
  lead_id uuid not null references leads(id) on delete cascade,
  staff_id uuid references staff(id),
  call_round int,
  body text not null,
  created_at timestamptz not null default now()
);

-- 체험·주문, 발송
create table orders (
  id bigint generated always as identity primary key,
  lead_id uuid not null references leads(id),
  product_id text not null references products(id),
  kind text not null check (kind in ('trial','purchase')),
  items jsonb not null default '[]',
  amount int not null default 0,
  pay_method text,                     -- bank, card ...
  paid_at timestamptz,
  status text not null default 'requested'
    check (status in ('requested','paid','shipped','done','cancelled','refunded')),
  ship_name text, ship_phone text, ship_address text,
  created_at timestamptz not null default now()
);
create table shipments (
  id bigint generated always as identity primary key,
  order_id bigint not null references orders(id) on delete cascade,
  carrier text,
  tracking_no text,
  shipped_at timestamptz,
  created_at timestamptz not null default now()
);

-- 잠금(RLS): 관리자는 전부, 상담사는 자기 담당 손님만, 익명은 아무것도 없음
do $$ declare t text; begin
  foreach t in array array['staff','products','pages','leads','lead_events','check_results',
    'sequences','sequence_steps','sms_outbox','consult_notes','orders','shipments'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy admin_all on %I for all to authenticated using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

create policy staff_self on staff for select to authenticated using (id = auth.uid());
create policy staff_read_products on products for select to authenticated using (is_staff());
create policy staff_read_pages on pages for select to authenticated using (is_staff());
create policy staff_read_sequences on sequences for select to authenticated using (is_staff());
create policy staff_read_steps on sequence_steps for select to authenticated using (is_staff());

create policy own_leads on leads for select to authenticated using (assigned_to = auth.uid());
create policy own_leads_update on leads for update to authenticated
  using (assigned_to = auth.uid()) with check (assigned_to = auth.uid());
create policy own_events on lead_events for select to authenticated
  using (exists (select 1 from leads l where l.id = lead_id and l.assigned_to = auth.uid()));
create policy own_checks on check_results for select to authenticated
  using (exists (select 1 from leads l where l.id = lead_id and l.assigned_to = auth.uid()));
create policy own_sms on sms_outbox for select to authenticated
  using (exists (select 1 from leads l where l.id = lead_id and l.assigned_to = auth.uid()));
create policy own_notes on consult_notes for all to authenticated
  using (exists (select 1 from leads l where l.id = lead_id and l.assigned_to = auth.uid()))
  with check (staff_id = auth.uid() and exists (select 1 from leads l where l.id = lead_id and l.assigned_to = auth.uid()));
create policy own_orders on orders for select to authenticated
  using (exists (select 1 from leads l where l.id = lead_id and l.assigned_to = auth.uid()));
create policy own_shipments on shipments for select to authenticated
  using (exists (select 1 from orders o join leads l on l.id = o.lead_id
                 where o.id = order_id and l.assigned_to = auth.uid()));

-- 로그인한 직원에게만 표 사용 허락 (Data API 자동 허락을 꺼 두었으므로 직접)
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- 첫 제품
insert into products (id, name, trial) values (
  'eno-hyeolmaek', '엔오 혈맥 세트',
  '{"name":"혈맥 세트(5일분)","items":["천혈단 10포","엔오플렉스 20정"],"price":23000,"free_shipping":true,"limit_note":"선착순 300분"}'
);
