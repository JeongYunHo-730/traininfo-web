-- TrainInfo v2: 편성표 업로드 변경 이력 및 이전 버전 복구용 테이블
-- 기존 formation_plans 테이블/데이터는 변경하지 않습니다. Supabase SQL Editor에서 한 번 실행하세요.
create table if not exists public.formation_plan_versions (
  id uuid primary key default gen_random_uuid(),
  plan_type text not null check (plan_type in ('ktx', 'eum')),
  plan_date date not null,
  title text not null,
  source_file text,
  row_count integer not null default 0,
  rows jsonb not null default '[]'::jsonb,
  original_uploaded_at timestamptz,
  archived_at timestamptz not null default now(),
  reason text not null default 'replaced'
);

create index if not exists formation_plan_versions_lookup_idx
  on public.formation_plan_versions (plan_type, plan_date, archived_at desc);

alter table public.formation_plan_versions enable row level security;
grant usage on schema public to service_role;
grant all on table public.formation_plan_versions to service_role;
