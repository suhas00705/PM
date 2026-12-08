-- Sales Review: target settings from the page (no more SQL for targets).
-- The page saves through /api/user-permissions (admin only, service key).
-- Run PART 10A, then 10B. Safe to re-run.

-- ============ PART 10A of 2 : columns + tables ============
alter table public.asm_se_target
  add column if not exists visible boolean not null default true,
  add column if not exists updated_by text,
  add column if not exists updated_at timestamptz;
alter table public.asm_basket_target
  add column if not exists updated_by text,
  add column if not exists updated_at timestamptz;
alter table public.asm_cp_target
  add column if not exists updated_by text,
  add column if not exists updated_at timestamptz;

create table if not exists public.asm_region_cfg(
  fy int not null, region text not null,
  visible boolean not null default true,
  updated_by text, updated_at timestamptz,
  primary key (fy, region));
grant select on public.asm_region_cfg
  to anon, authenticated;

-- every change, who and when (read by the page)
create table if not exists public.asm_target_log(
  id bigserial primary key,
  at timestamptz not null default now(),
  by_email text, kind text, fy int,
  region text, name text,
  old_value numeric, new_value numeric,
  note text);
grant select on public.asm_target_log
  to anon, authenticated;

-- ============ PART 10B of 2 : check ============
select (select count(*) from asm_se_target where fy = 2026) se,
       (select count(*) from asm_basket_target where fy = 2026) bk,
       (select count(*) from asm_cp_target where fy = 2026) cp;

-- ============ PART 10C (8 Dec, run after 10A) : region target ============
-- Region yearly target set in Targets -> Overview. Empty = sum of the
-- region's sales engineer targets (as before).
alter table public.asm_region_cfg
  add column if not exists yearly numeric;
