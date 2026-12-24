-- Supabase SQL Editor에서 한 번 실행하세요.
create table if not exists public.formation_plans (
  id uuid primary key default gen_random_uuid(),
  plan_type text not null check (plan_type in ('ktx', 'eum')),
  plan_date date not null,
  title text not null,
  source_file text,
  row_count integer not null default 0,
  rows jsonb not null default '[]'::jsonb,
  uploaded_at timestamptz not null default now(),
  constraint formation_plans_type_date_unique unique (plan_type, plan_date)
);

alter table public.formation_plans enable row level security;

-- 이 테이블은 Node 서버의 service_role 키로만 접근합니다.
-- service_role 키는 절대 브라우저 코드에 넣지 마세요.

-- 서버 관리자 역할에 테이블 접근 권한을 부여합니다.
grant usage on schema public to service_role;
grant all on table public.formation_plans to service_role;
