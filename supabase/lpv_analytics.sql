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


-- ====================================================================
-- Part 16C (14-Dec-2026): fast bases hy_lb / hy_db + fast hy_data / hy_visits (replaces the 16B versions above)
-- ====================================================================
-- Part 16C (14-Dec-2026): fast bases for this tab. ptt_leads_base() takes ~5 s on 17k leads (per-row JSON text
-- conversion), so hy_data / hy_visits read leads_cache / potentials_cache directly and map regions once per
-- distinct (region, owner) pair with the same ptt_region / ptt_lead_grp rules.
create or replace function public.hy_lb()
returns table(id text, name text, company text, owner text, rg text, status text, grp text,
              created timestamptz, last_act timestamptz, value numeric)
language sql stable security definer set search_path = public as $$
with b as materialized (
  select l.id::text id, l.full_name name, l.company, nullif(trim(l.owner_name), '') owner, l.region raw,
         nullif(trim(l.lead_status), '') status, l.created_time created,
         coalesce(l.last_activity_time, l.modified_time, l.created_time) last_act, l.order_value value
  from leads_cache l where coalesce(l.last_activity_time, l.modified_time) is not null),
rm as (select coalesce(raw, '') || '|' || coalesce(owner, '') k, ptt_region(raw, owner) rg
       from (select distinct raw, owner from b) x)
select b.id, b.name, b.company, b.owner, rm.rg, b.status, ptt_lead_grp(b.status), b.created, b.last_act, b.value
from b join rm on rm.k = coalesce(b.raw, '') || '|' || coalesce(b.owner, '');
$$;

create or replace function public.hy_db()
returns table(id text, name text, account text, owner text, rg text, stage text, sgrp text,
              amount numeric, closing date, created timestamptz, last_act timestamptz)
language sql stable security definer set search_path = public as $$
with b as materialized (
  select p.id::text id, p.deal_name name, p.account_name account, nullif(trim(p.owner_name), '') owner, p.region raw,
         coalesce(nullif(trim(p.stage), ''), '(blank)') stage, coalesce(p.amount, 0) amount,
         case when p.closing_date ~ '^\d{4}-\d{2}-\d{2}' then left(p.closing_date, 10)::date end closing,
         p.created_time created, coalesce(p.last_activity_time, p.modified_time, p.created_time) last_act
  from potentials_cache p where coalesce(p.last_activity_time, p.modified_time) is not null),
rm as (select coalesce(raw, '') || '|' || coalesce(owner, '') k, ptt_region(raw, owner) rg
       from (select distinct raw, owner from b) x)
select b.id, b.name, b.account, b.owner, rm.rg, b.stage,
       case when b.stage ~* 'won' then 'Won' when b.stage ~* '(lost|closed|drop|cancel)' then 'Lost' else 'Open' end,
       b.amount, b.closing, b.created, b.last_act
from b join rm on rm.k = coalesce(b.raw, '') || '|' || coalesce(b.owner, '');
$$;
create or replace function public.hy_key(t text) returns text
language sql immutable as $$ select nullif(upper(regexp_replace(coalesce(t, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

-- Leads with no update for p_days (open: not dropped / not given to dealers), created in the last 2 years;
-- potentials still Open whose closing date is in a past month (or blank), last 2 years;
-- engineers with email + region; PM senders; mail log.
create or replace function public.hy_data(p_days int default 30)
returns jsonb language sql stable security definer set search_path = public as $$
with LB as materialized (select * from hy_lb()),
L as (
  select id, name, company, owner, rg, status,
         created::date c, last_act::date la, coalesce(value, 0) v
  from LB
  where grp in ('Untouched', 'Working', 'Qualified')
    and created >= now() - interval '2 years'
    and last_act < now() - make_interval(days => greatest(p_days, 1))),
P as (
  select id, name, account, owner, rg, stage, round(amount / 100000.0, 2) v,
         closing, created::date c, last_act::date la
  from hy_db()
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
  from LB where created >= now() - interval '2 years' group by 1),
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
LB as materialized (select company, name, created from hy_lb()),
DB as materialized (select account, name, created, sgrp from hy_db()),
lk as (
  select hy_key(company) k, created::date c from LB where hy_key(company) is not null
  union all
  select hy_key(name), created::date from LB where hy_key(name) is not null),
dk as (
  select hy_key(account) k, created::date c, sgrp from DB where hy_key(account) is not null
  union all
  select hy_key(name), created::date, sgrp from DB where hy_key(name) is not null),
la_ as (
  select cu.owner, cu.k, count(*) la, count(*) filter (where lk.c >= cu.f - 7) lf,
         min(lk.c) filter (where lk.c >= cu.f - 7) lfd
  from cu join lk on lk.k = cu.k group by 1, 2),
da_ as (
  select cu.owner, cu.k, count(*) da, count(*) filter (where dk.c >= cu.f - 7) df,
         count(*) filter (where dk.sgrp = 'Won') dw
  from cu join dk on dk.k = cu.k group by 1, 2),
res as (
  select cu.*, coalesce(a.la, 0) la, coalesce(a.lf, 0) lf, a.lfd,
         coalesce(b.da, 0) da, coalesce(b.df, 0) df, coalesce(b.dw, 0) dw
  from cu left join la_ a on a.owner = cu.owner and a.k = cu.k
          left join da_ b on b.owner = cu.owner and b.k = cu.k)
select jsonb_build_object(
  'asof', now(), 'months', p_months,
  'daily', (select coalesce(jsonb_agg(jsonb_build_array(owner, d, n)), '[]')
            from (select owner, d, count(*) n from v group by 1, 2) x),
  'cust',  (select coalesce(jsonb_agg(jsonb_build_array(owner, nm, n, f, l, ds, la, lf, lfd, da, df, dw)), '[]') from res),
  'last_sync', (select max(synced_at) from zoho_meetings));
$$;
grant execute on function public.hy_visits(int) to anon, authenticated;
notify pgrst, 'reload schema';


-- ====================================================================
-- Part 16D (14-Dec-2026): reassign log + active Zoho users list in hy_data (for the "New owner" picker)
create table if not exists public.hy_reassign_log(
  id bigserial primary key,
  at timestamptz default now(),
  by_email text, module text,
  from_owner text, to_owner text, to_id text,
  n_ok int, n_failed int, ids text[], note text);
alter table public.hy_reassign_log enable row level security;

create or replace function public.hy_data(p_days int default 30)
returns jsonb language sql stable security definer set search_path = public as $$
with LB as materialized (select * from hy_lb()),
L as (
  select id, name, company, owner, rg, status,
         created::date c, last_act::date la, coalesce(value, 0) v
  from LB
  where grp in ('Untouched', 'Working', 'Qualified')
    and created >= now() - interval '2 years'
    and last_act < now() - make_interval(days => greatest(p_days, 1))),
P as (
  select id, name, account, owner, rg, stage, round(amount / 100000.0, 2) v,
         closing, created::date c, last_act::date la
  from hy_db()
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
  from LB where created >= now() - interval '2 years' group by 1),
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
  'users', (select coalesce(jsonb_agg(jsonb_build_array(id, full_name, email, profile, role) order by full_name), '[]')
            from zoho_users where coalesce(active, true) and synced_at >= now() - interval '3 days'),
  'users_synced', (select max(synced_at) from zoho_users));
$$;
grant execute on function public.hy_data(int) to anon, authenticated;
notify pgrst, 'reload schema';


-- ====================================================================
-- Part 16E (14-Dec-2026): visits for any date range (calendar / month picker in Visit pattern + Repeat visits).
-- Like hy_visits, but cust = only customers visited 2+ times; conv = per-engineer totals (keeps payload small).
-- Same idea as hy_visits, but for p_from..p_to (inclusive). Max 13 months. "Lead after" = from 7 days before first visit in the range.
create or replace function public.hy_visits_r(p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = public as $$
with rg as (
  select greatest(p_from, p_to - interval '13 months')::date f, least(p_to, current_date)::date t),
v as (
  select owner, (start_at at time zone 'Asia/Kolkata')::date d, what_name,
         hy_key(what_name) k
  from zoho_meetings, rg
  where start_at >= rg.f::timestamp at time zone 'Asia/Kolkata'
    and start_at < (rg.t + 1)::timestamp at time zone 'Asia/Kolkata'
    and owner is not null),
cu as (
  select owner, k, max(what_name) nm, count(*) n, min(d) f, max(d) l,
         (array_agg(d order by d desc))[1:12] ds
  from v where k is not null group by 1, 2),
LB as materialized (select company, name, created from hy_lb()),
DB as materialized (select account, name, created, sgrp from hy_db()),
lk as (
  select hy_key(company) k, created::date c from LB where hy_key(company) is not null
  union all
  select hy_key(name), created::date from LB where hy_key(name) is not null),
dk as (
  select hy_key(account) k, created::date c, sgrp from DB where hy_key(account) is not null
  union all
  select hy_key(name), created::date, sgrp from DB where hy_key(name) is not null),
la_ as (
  select cu.owner, cu.k, count(*) la, count(*) filter (where lk.c >= cu.f - 7) lf,
         min(lk.c) filter (where lk.c >= cu.f - 7) lfd
  from cu join lk on lk.k = cu.k group by 1, 2),
da_ as (
  select cu.owner, cu.k, count(*) da, count(*) filter (where dk.c >= cu.f - 7) df,
         count(*) filter (where dk.sgrp = 'Won') dw
  from cu join dk on dk.k = cu.k group by 1, 2),
res as (
  select cu.*, coalesce(a.la, 0) la, coalesce(a.lf, 0) lf, a.lfd,
         coalesce(b.da, 0) da, coalesce(b.df, 0) df, coalesce(b.dw, 0) dw
  from cu left join la_ a on a.owner = cu.owner and a.k = cu.k
          left join da_ b on b.owner = cu.owner and b.k = cu.k)
select jsonb_build_object(
  'asof', now(), 'from', (select f from rg), 'to', (select t from rg),
  'daily', (select coalesce(jsonb_agg(jsonb_build_array(owner, d, n)), '[]')
            from (select owner, d, count(*) n from v group by 1, 2) x),
  'conv',  (select coalesce(jsonb_agg(jsonb_build_array(owner, c, n, lf, df, rep, anyo)), '[]')
            from (select owner, count(*) c, sum(n) n, count(*) filter (where lf > 0) lf,
                         count(*) filter (where df > 0) df,
                         count(*) filter (where n >= 2 and la = 0 and da = 0) rep,
                         count(*) filter (where lf > 0 or df > 0) anyo
                  from res group by 1) y),
  'cust',  (select coalesce(jsonb_agg(jsonb_build_array(owner, nm, n, f, l, ds, la, lf, lfd, da, df, dw)), '[]')
            from res where n >= 2),
  'last_sync', (select max(synced_at) from zoho_meetings));
$$;
grant execute on function public.hy_visits_r(date, date) to anon, authenticated;
notify pgrst, 'reload schema';

-- Channel partners visited in p_from..p_to, with their business (SAP OB / invoices, ₹ lakh) in the period
-- and OB in the same-length period just before. Separate call so the visits load stays fast.
create or replace function public.hy_cp_r(p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = public as $$
with rg as (
  select greatest(p_from, p_to - interval '13 months')::date f, least(p_to, current_date)::date t),
cu as (
  select owner, hy_key(what_name) k, count(*) n,
         min((start_at at time zone 'Asia/Kolkata')::date) f, max((start_at at time zone 'Asia/Kolkata')::date) l
  from zoho_meetings, rg
  where start_at >= rg.f::timestamp at time zone 'Asia/Kolkata'
    and start_at < (rg.t + 1)::timestamp at time zone 'Asia/Kolkata'
    and owner is not null and what_name is not null
  group by 1, 2),
cpa as (
  select card_name, max(account_type) t,
         sum(doc_total_fc) filter (where doc_type = 'OB' and posting_date >= rg.f) ob,
         sum(doc_total_fc) filter (where doc_type = 'OB' and posting_date < rg.f) obp,
         sum(doc_total_fc) filter (where doc_type = 'INV' and posting_date >= rg.f) inv
  from sales_lines, rg
  where doc_type in ('OB', 'INV')
    and posting_date >= rg.f - (rg.t - rg.f + 1) and posting_date <= rg.t
    and account_type in ('Channel Partner', 'Channel Partners', 'Value Added Reseller',
                         'Distributor', 'Dealer', 'SCP (Service Channel Partner)')
  group by 1),
cpk as (
  select hy_key(card_name) k, max(card_name) card, max(t) t,
         sum(ob) ob, sum(obp) obp, sum(inv) inv
  from cpa where hy_key(card_name) is not null group by 1)
select jsonb_build_object(
  'from', (select f from rg), 'to', (select t from rg),
  'cp', (select coalesce(jsonb_agg(jsonb_build_array(cu.owner, c.card, c.t, cu.n, cu.f, cu.l,
             round(coalesce(c.ob, 0) / 1e5, 2), round(coalesce(c.obp, 0) / 1e5, 2),
             round(coalesce(c.inv, 0) / 1e5, 2))), '[]')
         from cu join cpk c on c.k = cu.k));
$$;
grant execute on function public.hy_cp_r(date, date) to anon, authenticated;
notify pgrst, 'reload schema';


-- ====================================================================
-- Part 16F (14-Dec-2026): hy_data adds Product/Solution Type to leads (index 9) and potentials (index 10) + potential qty (index 11)
-- for the Product Basket / Product Type / Product Series filters and the lead/potential list pop-ups.
create or replace function public.hy_data(p_days int default 30)
returns jsonb language sql stable security definer set search_path = public as $$
with LB as materialized (select * from hy_lb()),
L as (
  select LB.id, LB.name, LB.company, LB.owner, LB.rg, LB.status,
         LB.created::date c, LB.last_act::date la, coalesce(LB.value, 0) v,
         coalesce(lc.product_solution_type, '[]'::jsonb) pst
  from LB left join leads_cache lc on lc.id = LB.id
  where grp in ('Untouched', 'Working', 'Qualified')
    and LB.created >= now() - interval '2 years'
    and LB.last_act < now() - make_interval(days => greatest(p_days, 1))),
P as (
  select d.id, d.name, d.account, d.owner, d.rg, d.stage, round(d.amount / 100000.0, 2) v,
         d.closing, d.created::date c, d.last_act::date la,
         coalesce(pc.product_solution_type, '[]'::jsonb) pst, pc.qty
  from hy_db() d left join potentials_cache pc on pc.id = d.id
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
  from LB where created >= now() - interval '2 years' group by 1),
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
  'leads', (select coalesce(jsonb_agg(jsonb_build_array(id, name, company, owner, rg, status, c, la, v, pst)
              order by la), '[]') from L),
  'pots',  (select coalesce(jsonb_agg(jsonb_build_array(id, name, account, owner, rg, stage, v, closing, c, la, pst, qty)
              order by closing nulls first), '[]') from P),
  'senders', (select coalesce(jsonb_agg(jsonb_build_array(email, name, basket) order by name), '[]')
              from hy_senders where active),
  'log', (select coalesce(jsonb_agg(jsonb_build_array(id, sent_at, from_name, to_email, engineer, region,
              kind, round, lead_ids, pot_ids, n_leads, n_pots, status) order by sent_at desc), '[]')
          from (select * from hy_mail_log where sent_at >= now() - interval '180 days'
                order by sent_at desc limit 2000) m),
  'users', (select coalesce(jsonb_agg(jsonb_build_array(id, full_name, email, profile, role) order by full_name), '[]')
            from zoho_users where coalesce(active, true) and synced_at >= now() - interval '3 days'),
  'users_synced', (select max(synced_at) from zoho_users));
$$;
grant execute on function public.hy_data(int) to anon, authenticated;
notify pgrst, 'reload schema';


-- ====================================================================
-- Part 16G (14-Dec-2026): visit details pop-up (click a visit cell in Visit pattern / a repeat-visit row).
-- Meetings of one engineer in p_from..p_to, with the outcome for each customer:
-- leads / potentials in Zoho (matched by name, like the rest of this tab) and SAP orders booked from p_from on.
create or replace function public.hy_visit_detail(p_owner text, p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = public as $$
with m as (
  select id, (start_at at time zone 'Asia/Kolkata') ts, title, what_name, hy_key(what_name) k
  from zoho_meetings
  where owner = p_owner
    and start_at >= p_from::timestamp at time zone 'Asia/Kolkata'
    and start_at < (least(p_to, p_from + 92) + 1)::timestamp at time zone 'Asia/Kolkata'),
ks as (select distinct k from m where k is not null),
ld as (
  select x.k, jsonb_agg(jsonb_build_array(l.id, l.full_name, l.lead_status, l.created_time::date,
           round(coalesce(l.order_value, 0) / 1e5, 2), l.owner_name) order by l.created_time desc) a
  from (select distinct x.k, l.id from leads_cache l
        cross join lateral (values (hy_key(l.company)), (hy_key(l.full_name))) x(k)
        where x.k in (select k from ks)) x
  join leads_cache l on l.id = x.id group by 1),
pd as (
  select x.k, jsonb_agg(jsonb_build_array(p.id, p.deal_name, p.stage, round(coalesce(p.amount, 0) / 1e5, 2),
           left(p.closing_date, 10), p.created_time::date, p.owner_name) order by p.created_time desc) a
  from (select distinct x.k, p.id from potentials_cache p
        cross join lateral (values (hy_key(p.account_name)), (hy_key(p.deal_name))) x(k)
        where x.k in (select k from ks)) x
  join potentials_cache p on p.id = x.id group by 1),
ob as (
  select hy_key(card_name) k, jsonb_agg(jsonb_build_array(posting_date, round(v / 1e5, 2)) order by posting_date) a
  from (select card_name, posting_date, sum(doc_total_fc) v from sales_lines
        where doc_type = 'OB' and posting_date >= p_from
          and card_name is not null group by 1, 2) s
  where hy_key(card_name) in (select k from ks) group by 1)
select jsonb_build_object(
  'meetings', (select coalesce(jsonb_agg(jsonb_build_array(id, ts, title, what_name, k) order by ts), '[]') from m),
  'leads', (select coalesce(jsonb_object_agg(k, a), '{}') from ld),
  'pots',  (select coalesce(jsonb_object_agg(k, a), '{}') from pd),
  'ob',    (select coalesce(jsonb_object_agg(k, a), '{}') from ob));
$$;
grant execute on function public.hy_visit_detail(text, date, date) to anon, authenticated;
notify pgrst, 'reload schema';
