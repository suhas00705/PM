-- ============================================================================
-- Lead-Potential's-Visits Analytics tab (lpv.html) – 14-Dec-2026
-- Run in Supabase SQL Editor, one part at a time. Safe to re-run.
-- ============================================================================

-- ============ PART 16A : tables ============
-- Zoho users with their login email (filled by /api/sync-leads, 3 times a day)
create table if not exists public.zoho_users(
  id text primary key,
  full_name text, email text, role text, profile text,
  active boolean default true,
  synced_at timestamptz default now());

-- PM senders shown in the "From" list (edited in the tab by the PM team)
create table if not exists public.hy_senders(
  email text primary key,
  name text, basket text,
  active boolean default true,
  updated_at timestamptz default now());
insert into public.hy_senders(email, name, basket) values
  ('suhas.s@elmeasure.com', 'Suhas', null)
on conflict do nothing;

-- one row per mail sent to an engineer
create table if not exists public.hy_mail_log(
  id bigserial primary key,
  sent_at timestamptz default now(),
  by_email text, from_name text, from_email text,
  to_email text, cc text, engineer text, region text,
  kind text, round int default 1,
  lead_ids text[], pot_ids text[],
  n_leads int, n_pots int,
  status text, resend_id text, note text);
create index if not exists hy_mail_log_eng on public.hy_mail_log(engineer, sent_at desc);

alter table public.zoho_users enable row level security;
alter table public.hy_senders enable row level security;
alter table public.hy_mail_log enable row level security;
-- no anon policies: only the server writes; the page reads through hy_data below.


-- ============ PART 16B : functions ============
create or replace function public.hy_key(t text) returns text
language sql immutable as $$ select nullif(upper(regexp_replace(coalesce(t, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

-- Leads with no update for p_days (open: not dropped / not given to dealers), created in the last 2 years;
-- potentials still Open whose closing date is in a past month (or blank), last 2 years;
-- engineers with email + region; PM senders; mail log.
create or replace function public.hy_data(p_days int default 30)
returns jsonb language sql stable security definer set search_path = public as $$
with L as (
  select id, name, company, owner, rg, status,
         created::date c, last_act::date la, coalesce(value, 0) v
  from ptt_leads_base()
  where grp in ('Untouched', 'Working', 'Qualified')
    and created >= now() - interval '2 years'
    and last_act < now() - make_interval(days => greatest(p_days, 1))),
P as (
  select id, name, account, owner, rg, stage, round(amount / 100000.0, 2) v,
         closing, created::date c, last_act::date la
  from ptt_deals_base()
  where sgrp = 'Open'
    and created >= now() - interval '2 years'
    and (closing < date_trunc('month', current_date)::date
         or (closing is null and created < now() - interval '30 days'))),
own as (
  select owner from L union select owner from P
  union select owner from zoho_meetings where start_at >= now() - interval '6 months'),
reg as (
  select hy_key(se) k, max(region) region from asm_se_target
  where fy = (select max(fy) from asm_se_target) group by 1),
lrg as (
  select hy_key(owner) k, mode() within group (order by rg) region
  from ptt_leads_base() where created >= now() - interval '2 years' group by 1),
usr as (
  select hy_key(full_name) k, max(email) email from zoho_users where coalesce(active, true) group by 1)
select jsonb_build_object(
  'asof', now(), 'days', p_days,
  'people', (select coalesce(jsonb_agg(jsonb_build_array(o.owner, u.email,
                 coalesce(r.region, l.region))), '[]')
             from own o left join usr u on u.k = hy_key(o.owner)
               left join reg r on r.k = hy_key(o.owner)
               left join lrg l on l.k = hy_key(o.owner)
             where o.owner is not null),
  'leads', (select coalesce(jsonb_agg(jsonb_build_array(id, name, company, owner, rg, status, c, la, v)
              order by la), '[]') from L),
  'pots',  (select coalesce(jsonb_agg(jsonb_build_array(id, name, account, owner, rg, stage, v, closing, c, la)
              order by closing nulls first), '[]') from P),
  'senders', (select coalesce(jsonb_agg(jsonb_build_array(email, name, basket) order by name), '[]')
              from hy_senders where active),
  'log', (select coalesce(jsonb_agg(jsonb_build_array(id, sent_at, from_name, to_email, engineer, region,
              kind, round, lead_ids, pot_ids, n_leads, n_pots, status) order by sent_at desc), '[]')
          from (select * from hy_mail_log where sent_at >= now() - interval '180 days'
                order by sent_at desc limit 2000) m),
  'users_synced', (select max(synced_at) from zoho_users));
$$;
grant execute on function public.hy_data(int) to anon, authenticated;

-- Visits (Zoho Meetings) for the last p_months: visits per engineer per day, and per engineer per customer
-- with whether a lead / potential exists for that customer, and whether one was created after the first visit.
create or replace function public.hy_visits(p_months int default 6)
returns jsonb language sql stable security definer set search_path = public as $$
with v as (
  select owner, (start_at at time zone 'Asia/Kolkata')::date d, what_name,
         hy_key(what_name) k
  from zoho_meetings
  where start_at >= (current_date - make_interval(months => greatest(p_months, 1)))
    and start_at < now() + interval '1 day'
    and owner is not null),
cu as (
  select owner, k, max(what_name) nm, count(*) n, min(d) f, max(d) l,
         (array_agg(d order by d desc))[1:8] ds
  from v where k is not null group by 1, 2),
lk as (
  select hy_key(company) k, id, created::date c, status from ptt_leads_base() where hy_key(company) is not null
  union all
  select hy_key(name), id, created::date, status from ptt_leads_base() where hy_key(name) is not null),
dk as (
  select hy_key(account) k, id, created::date c, stage, sgrp from ptt_deals_base() where hy_key(account) is not null
  union all
  select hy_key(name), id, created::date, stage, sgrp from ptt_deals_base() where hy_key(name) is not null),
res as (
  select cu.*,
    (select count(*) from lk where lk.k = cu.k) la,
    (select count(*) from lk where lk.k = cu.k and lk.c >= cu.f - 7) lf,
    (select min(lk.c) from lk where lk.k = cu.k and lk.c >= cu.f - 7) lfd,
    (select count(*) from dk where dk.k = cu.k) da,
    (select count(*) from dk where dk.k = cu.k and dk.c >= cu.f - 7) df,
    (select count(*) from dk where dk.k = cu.k and dk.sgrp = 'Won') dw
  from cu)
select jsonb_build_object(
  'asof', now(), 'months', p_months,
  'daily', (select coalesce(jsonb_agg(jsonb_build_array(owner, d, n)), '[]')
            from (select owner, d, count(*) n from v group by 1, 2) x),
  'cust',  (select coalesce(jsonb_agg(jsonb_build_array(owner, nm, n, f, l, ds, la, lf, lfd, da, df, dw)), '[]') from res),
  'last_sync', (select max(synced_at) from zoho_meetings));
$$;
grant execute on function public.hy_visits(int) to anon, authenticated;
notify pgrst, 'reload schema';
