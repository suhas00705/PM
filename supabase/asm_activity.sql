-- Sales Review: SE activity (visits, quotes) from Zoho.
-- Filled by /api/sync-oa-deals?part=meetings and ?part=quotes.
-- Run PART 9A, then 9B. Safe to re-run.

-- ============ PART 9A of 2 : tables ============
create table if not exists public.zoho_meetings(
  id text primary key,
  owner text, owner_id text,
  start_at timestamptz, title text, what_name text,
  created_at timestamptz, modified_at timestamptz,
  synced_at timestamptz default now());
create index if not exists zoho_meetings_start
  on public.zoho_meetings(start_at);

create table if not exists public.zoho_quotes(
  id text primary key,
  quote_no text, version_no int,
  owner text, owner_id text,
  created_at timestamptz, region text,
  grand_total numeric, stage text,
  modified_at timestamptz,
  synced_at timestamptz default now());
create index if not exists zoho_quotes_created
  on public.zoho_quotes(created_at);

alter table public.zoho_meetings enable row level security;
alter table public.zoho_quotes enable row level security;
-- no anon policies: only the server (service key) writes,
-- the page reads through asm_activity below.

-- ============ PART 9B of 2 : function ============
-- visits = meetings by start date (IST month),
-- quotes = distinct quote numbers by created month,
-- weeks  = visits per Fri->Thu week, last 9 weeks.
create or replace function public.asm_activity(p_cy int)
returns jsonb language sql stable security definer
set search_path = public as $$
with mt as (
  select owner,
    (start_at at time zone 'Asia/Kolkata')::date as d
  from zoho_meetings
  where start_at >= make_date(p_cy, 4, 1)
    and start_at < make_date(p_cy + 1, 4, 1)),
qt as (
  select owner,
    coalesce(nullif(trim(quote_no), ''), id) as qn,
    (created_at at time zone 'Asia/Kolkata')::date as d
  from zoho_quotes
  where created_at >= make_date(p_cy, 4, 1)
    and created_at < make_date(p_cy + 1, 4, 1))
select jsonb_build_object(
  'visits', coalesce((select jsonb_agg(jsonb_build_array(
      owner, m, n)) from (
      select owner, extract(month from d)::int m,
        count(*) n from mt group by 1, 2) x), '[]'),
  'quotes', coalesce((select jsonb_agg(jsonb_build_array(
      owner, m, n)) from (
      select owner, extract(month from d)::int m,
        count(distinct qn) n from qt group by 1, 2) x), '[]'),
  'weeks', coalesce((select jsonb_agg(jsonb_build_array(
      wk, owner, n)) from (
      select d - ((extract(isodow from d)::int + 2) % 7)
        as wk, owner, count(*) n
      from mt
      where d > (now() at time zone 'Asia/Kolkata')::date - 70
        and d <= (now() at time zone 'Asia/Kolkata')::date
      group by 1, 2) w), '[]'),
  'last_sync', (select max(synced_at) from zoho_meetings));
$$;
grant execute on function public.asm_activity(int)
  to anon, authenticated;

-- PART 9C (check, after the first sync):
-- select jsonb_array_length(asm_activity(2026)->'visits');
