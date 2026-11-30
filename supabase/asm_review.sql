-- ASM Review tab (27-Nov-2026). Run PART 1 to PART 4 one by one.
-- Safe to re-run. Read-only except the weekly commit.

-- ============ PART 1 of 4 : target tables ============
create table if not exists public.asm_se_target(
  fy int not null, region text not null,
  se text not null, yearly numeric not null,
  primary key (fy, region, se));
create table if not exists public.asm_basket_target(
  fy int not null, region text not null,
  basket text not null, yearly numeric not null,
  primary key (fy, region, basket));
grant select on public.asm_se_target
  to anon, authenticated;
grant select on public.asm_basket_target
  to anon, authenticated;

-- ============ PART 2 of 4 : Nitin targets (Vantage) ============
insert into public.asm_se_target values
 (2026, 'Hyderabad', 'Kappara Nagaraj', 1800),
 (2026, 'Hyderabad', 'Muppidi Ratna Kumar', 1550),
 (2026, 'Hyderabad', 'Sagar Kumar Bolli', 1100),
 (2026, 'Hyderabad', 'Ramana Reddy Kunnam', 850),
 (2026, 'Hyderabad', 'Nagulapalli Naga Raj', 800),
 (2026, 'Hyderabad', 'Tsaliki Ravi Shankar', 210),
 (2026, 'Hyderabad', 'New SE-Hyderabad', 200),
 (2026, 'Hyderabad', 'Kondara Srikanth', 90),
 (2026, 'Vijayawada', 'Gadde Venkateswara Rao', 1100),
 (2026, 'Vijayawada', 'Vidhyasagar Ippili', 500),
 (2026, 'Vijayawada', 'New SE-Vijayawada', 100),
 (2026, 'East India', 'Gautam Chattopadhyay', 400),
 (2026, 'East India', 'Ajay Kumar Sethy', 250),
 (2026, 'East India', 'New SE 2-East India', 150),
 (2026, 'East India', 'New SE 3-East India', 150),
 (2026, 'East India', 'New SE 1-East India', 100)
on conflict (fy, region, se)
  do update set yearly = excluded.yearly;

insert into public.asm_basket_target values
 (2026, 'Hyderabad', 'Prepaid', 3590),
 (2026, 'Hyderabad', 'Panel Meters', 930),
 (2026, 'Hyderabad', 'SWITCHGEAR', 910),
 (2026, 'Hyderabad', 'Transfer Switch', 830),
 (2026, 'Hyderabad', 'ACCL', 340),
 (2026, 'Vijayawada', 'SWITCHGEAR', 680),
 (2026, 'Vijayawada', 'Panel Meters', 460),
 (2026, 'Vijayawada', 'Transfer Switch', 280),
 (2026, 'Vijayawada', 'Prepaid', 190),
 (2026, 'Vijayawada', 'ACCL', 90),
 (2026, 'East India', 'SWITCHGEAR', 350),
 (2026, 'East India', 'Transfer Switch', 290),
 (2026, 'East India', 'Panel Meters', 190),
 (2026, 'East India', 'ACCL', 120),
 (2026, 'East India', 'Prepaid', 100)
on conflict (fy, region, basket)
  do update set yearly = excluded.yearly;

-- ============ PART 3 of 4 : weekly OB commit ============
create table if not exists public.asm_commit(
  week_start date not null, region text not null,
  amount numeric not null, note text, by_name text,
  updated_at timestamptz not null default now(),
  primary key (week_start, region));
grant select on public.asm_commit to anon, authenticated;

create or replace function public.asm_commit_save(
  p_week date, p_region text, p_amount numeric,
  p_note text, p_by text)
returns jsonb language plpgsql security definer
set search_path = public as $$
begin
  if p_week is null or extract(isodow from p_week) <> 2 then
    raise exception 'week must start on a Tuesday';
  end if;
  if p_amount is null or p_amount < 0
     or p_amount > 100000 then
    raise exception 'amount out of range';
  end if;
  if not exists (select 1 from asm_se_target
                 where region = p_region) then
    raise exception 'unknown region';
  end if;
  insert into asm_commit(week_start, region, amount,
                         note, by_name, updated_at)
  values (p_week, p_region, p_amount,
          left(p_note, 300), left(p_by, 80), now())
  on conflict (week_start, region) do update
    set amount = excluded.amount, note = excluded.note,
        by_name = excluded.by_name, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;
revoke all on function
  public.asm_commit_save(date, text, numeric, text, text)
  from public;
grant execute on function
  public.asm_commit_save(date, text, numeric, text, text)
  to anon, authenticated;

-- ============ PART 4 of 4 : read functions ============
-- Sales lines of the FY with the same region rules as
-- Region Tracking / Path to Target (ptt_base), plus SE.
create or replace function public.asm_lines(p_cy int)
returns table(d text, m int, pdate date, doc text,
  card text, rg text, se text, bk text, v numeric,
  zid text)
language sql stable security definer
set search_path = public as $$
with ov as materialized (
  select array(select ov_key from pm_card_override
               where ov_mode = 'OEM') as oem,
         array(select ov_key from pm_card_override
               where ov_mode = 'OEM_B') as oemb,
         array(select ov_key from pm_card_override
               where ov_mode = 'EXCL') as excl),
ob_cust as materialized (
  select card_name, region,
         sum(abs(coalesce(doc_total_fc, 0))) as v
  from sales_lines
  where doc_type = 'OB' and region is not null
    and card_name is not null
  group by 1, 2),
cust_region as materialized (
  select distinct on (card_name) card_name, region
  from ob_cust order by card_name, v desc),
src as (
  select s.doc_type, s.posting_date, s.doc_num,
    s.card_name, s.slp_name, s.doc_total_fc,
    s.zoho_parent_id,
    upper(trim(coalesce(case when s.doc_type = 'OB'
      then s.region else coalesce(c.region, s.region)
      end, ''))) as ur,
    case
      when s.card_name = any(ov.oem) then 'OEM'
      when s.card_name || '|' || coalesce(s.product_basket, '')
           = any(ov.oemb) then 'OEM'
      when coalesce(s.product_basket, '') = 'OEM'
           and s.card_name = any(ov.excl) then null
      else coalesce(nullif(trim(s.product_basket), ''),
                    '(blank)')
    end as eb
  from sales_lines s cross join ov
  left join cust_region c
    on s.doc_type <> 'OB' and c.card_name = s.card_name
  where s.fy_start = p_cy)
select s.doc_type,
  extract(month from s.posting_date)::int,
  s.posting_date, s.doc_num::text, s.card_name,
  case
    when s.eb = 'OEM' then 'OEM'
    when coalesce(s.slp_name, '') ilike 'dileep%'
      then 'Data Centre'
    when s.ur like 'EXPORT%' or s.ur like 'IBU%'
      then 'Export'
    when s.ur = 'GOVT PROJECTS' then 'Govt Projects'
    when s.ur = 'HYDERABAD' then 'Hyderabad'
    when s.ur = 'VIJAYAWADA' then 'Vijayawada'
    when s.ur = 'KARNATAKA' then 'Karnataka'
    when s.ur = 'DELHI NCR' then 'Delhi NCR'
    when s.ur = 'MUMBAI' then 'Mumbai'
    when s.ur = 'GUJARAT' then 'Gujarat'
    when s.ur = 'CHENNAI' then 'Chennai'
    when s.ur = 'PUNE' then 'Pune'
    when s.ur = 'MADURAI AND SALEM'
      then 'Madurai & Salem'
    when s.ur = 'COIMBATORE' then 'Coimbatore'
    when s.ur = 'PUNJAB' then 'Punjab'
    when s.ur in ('EAST INDIA', 'EAST') then 'East India'
    when s.ur = 'EASTERN UP' then 'Eastern UP'
    when s.ur in ('NAGPUR AND CG', 'NAGPUR & CG')
      then 'Nagpur & CG'
    when s.ur = 'NORTH KERALA' then 'North Kerala'
    when s.ur = 'SOUTH KERALA' then 'South Kerala'
    when s.ur = 'MP' then 'MP'
    when s.ur = 'RAJASTHAN' then 'Rajasthan'
    when s.ur = 'GOA' then 'Goa'
    else 'Other regions' end,
  coalesce(nullif(trim(s.slp_name), ''), '(no SE)'),
  regexp_replace(s.eb, '\s+', ' ', 'g'),
  coalesce(s.doc_total_fc, 0) / 100000.0,
  s.zoho_parent_id
from src s
where s.eb is not null;
$$;
grant execute on function public.asm_lines(int)
  to anon, authenticated;

-- One call for the whole tab: sales by month x region
-- x SE x basket, deals and leads by owner, targets,
-- weekly commits.
create or replace function public.asm_review(
  p_cy int, p_rgs text[])
returns jsonb language sql stable security definer
set search_path = public as $$
with l as materialized (
  select * from asm_lines(p_cy) where rg = any(p_rgs)),
dl as (
  select owner, rg,
    case when sgrp = 'Open' and stage ~* 'hold'
         then 'Hold' else sgrp end as g,
    extract(month from closing)::int as m,
    count(*) as n, sum(amount) / 100000.0 as v
  from ptt_deals_base()
  where rg = any(p_rgs)
    and closing >= make_date(p_cy, 4, 1)
    and closing < make_date(p_cy + 1, 4, 1)
  group by 1, 2, 3, 4),
ld as (
  select owner, rg, extract(month from created)::int m,
    grp, count(*) n,
    coalesce(sum(value), 0) / 100000.0 v
  from ptt_leads_base()
  where rg = any(p_rgs)
    and created >= make_date(p_cy, 4, 1)
    and created < make_date(p_cy + 1, 4, 1)
  group by 1, 2, 3, 4)
select jsonb_build_object(
  'cy', p_cy,
  'max_ob', (select max(pdate) from l where d = 'OB'),
  'max_inv', (select max(pdate) from l where d = 'INV'),
  'last_sync', (select jsonb_build_object(
      'at', finished_at, 'status', status)
    from sales_sync_log order by id desc limit 1),
  'sales', coalesce((select jsonb_agg(jsonb_build_array(
      d, m, rg, se, bk, round(v, 4))) from (
      select d, m, rg, se, bk, sum(v) v from l
      group by 1, 2, 3, 4, 5) x), '[]'),
  'deals', coalesce((select jsonb_agg(jsonb_build_array(
      owner, rg, g, m, n, round(v, 3))) from dl), '[]'),
  'leads', coalesce((select jsonb_agg(jsonb_build_array(
      owner, rg, m, grp, n, round(v, 3))) from ld), '[]'),
  'se_t', coalesce((select jsonb_agg(jsonb_build_array(
      region, se, yearly)) from asm_se_target
      where fy = p_cy and region = any(p_rgs)), '[]'),
  'bk_t', coalesce((select jsonb_agg(jsonb_build_array(
      region, basket, yearly)) from asm_basket_target
      where fy = p_cy and region = any(p_rgs)), '[]'),
  'weeks', coalesce((select jsonb_agg(jsonb_build_array(
      wk, rg, round(v, 3))) from (
      select pdate - ((extract(isodow from pdate)::int + 5) % 7)
               as wk, rg, sum(v) v
      from l where d = 'OB'
        and pdate > current_date - 70
      group by 1, 2) w), '[]'),
  'commit', coalesce((select jsonb_agg(jsonb_build_array(
      week_start, region, amount, note, by_name,
      updated_at) order by week_start desc)
      from asm_commit where region = any(p_rgs)
        and week_start > current_date - 120), '[]'));
$$;
grant execute on function public.asm_review(int, text[])
  to anon, authenticated;

-- Drill-down lists with Zoho ids.
-- p_kind: 'OB' | 'INV' | 'won' | 'open' | 'leads'
create or replace function public.asm_list(
  p_cy int, p_rgs text[], p_kind text,
  p_months int[], p_se text)
returns jsonb language sql stable security definer
set search_path = public as $$
select case
 when p_kind in ('OB', 'INV') then coalesce((
  select jsonb_agg(jsonb_build_array(doc, dt, card, rg,
    se, round(v, 3), zid) order by v desc)
  from (select doc, min(pdate) dt, min(card) card,
          min(rg) rg, min(se) se, sum(v) v, max(zid) zid
        from asm_lines(p_cy)
        where d = p_kind and rg = any(p_rgs)
          and (coalesce(cardinality(p_months), 0) = 0
               or m = any(p_months))
          and (p_se is null or lower(btrim(se)) = lower(btrim(p_se)))
        group by doc order by sum(v) desc limit 400) x),
  '[]')
 when p_kind in ('won', 'open') then coalesce((
  select jsonb_agg(jsonb_build_array(id, name, account,
    owner, rg, stage, round(amount / 100000.0, 3),
    closing) order by amount desc)
  from (select * from ptt_deals_base()
        where rg = any(p_rgs)
          and closing >= make_date(p_cy, 4, 1)
          and closing < make_date(p_cy + 1, 4, 1)
          and (coalesce(cardinality(p_months), 0) = 0
               or extract(month from closing)::int
                  = any(p_months))
          and (p_se is null
               or lower(btrim(owner)) = lower(btrim(p_se)))
          and (case when p_kind = 'won' then sgrp = 'Won'
               else sgrp = 'Open' and stage !~* 'hold' end)
        order by amount desc limit 400) x), '[]')
 else coalesce((
  select jsonb_agg(jsonb_build_array(id, name, company,
    owner, rg, status, round(coalesce(value, 0)
    / 100000.0, 3), created::date) order by created desc)
  from (select * from ptt_leads_base()
        where rg = any(p_rgs)
          and created >= make_date(p_cy, 4, 1)
          and created < make_date(p_cy + 1, 4, 1)
          and (coalesce(cardinality(p_months), 0) = 0
               or extract(month from created)::int
                  = any(p_months))
          and (p_se is null
               or lower(btrim(owner)) = lower(btrim(p_se)))
          and grp <> 'Dropped'
        order by created desc limit 400) x), '[]')
 end;
$$;
grant execute on function
  public.asm_list(int, text[], text, int[], text)
  to anon, authenticated;

-- PART 5 : faster loading (the tab calls these 3 in parallel)
create or replace function public.asm_sales(
  p_cy int, p_rgs text[])
returns jsonb language sql stable security definer
set search_path = public as $$
with l as materialized (
  select * from asm_lines(p_cy) where rg = any(p_rgs))
select jsonb_build_object(
  'cy', p_cy,
  'max_ob', (select max(pdate) from l where d = 'OB'),
  'max_inv', (select max(pdate) from l where d = 'INV'),
  'last_sync', (select jsonb_build_object(
      'at', finished_at, 'status', status)
    from sales_sync_log order by id desc limit 1),
  'sales', coalesce((select jsonb_agg(jsonb_build_array(
      d, m, rg, se, bk, round(v, 4))) from (
      select d, m, rg, se, bk, sum(v) v from l
      group by 1, 2, 3, 4, 5) x), '[]'),
  'se_t', coalesce((select jsonb_agg(jsonb_build_array(
      region, se, yearly)) from asm_se_target
      where fy = p_cy and region = any(p_rgs)), '[]'),
  'bk_t', coalesce((select jsonb_agg(jsonb_build_array(
      region, basket, yearly)) from asm_basket_target
      where fy = p_cy and region = any(p_rgs)), '[]'),
  'weeks', coalesce((select jsonb_agg(jsonb_build_array(
      wk, rg, round(v, 3))) from (
      select pdate - ((extract(isodow from pdate)::int + 5) % 7)
               as wk, rg, sum(v) v
      from l where d = 'OB'
        and pdate > current_date - 70
      group by 1, 2) w), '[]'),
  'commit', coalesce((select jsonb_agg(jsonb_build_array(
      week_start, region, amount, note, by_name,
      updated_at) order by week_start desc)
      from asm_commit where region = any(p_rgs)
        and week_start > current_date - 120), '[]'));
$$;
grant execute on function public.asm_sales(int, text[])
  to anon, authenticated;

create or replace function public.asm_pipe(
  p_cy int, p_rgs text[], p_what text)
returns jsonb language sql stable security definer
set search_path = public as $$
select case when p_what = 'deals' then coalesce((
  select jsonb_agg(jsonb_build_array(owner, rg, g, m, n,
    round(v, 3))) from (
    select owner, rg,
      case when sgrp = 'Open' and stage ~* 'hold'
           then 'Hold' else sgrp end as g,
      extract(month from closing)::int as m,
      count(*) as n, sum(amount) / 100000.0 as v
    from ptt_deals_base()
    where rg = any(p_rgs)
      and closing >= make_date(p_cy, 4, 1)
      and closing < make_date(p_cy + 1, 4, 1)
    group by 1, 2, 3, 4) x), '[]')
else coalesce((
  select jsonb_agg(jsonb_build_array(owner, rg, m, grp, n,
    round(v, 3))) from (
    select owner, rg, extract(month from created)::int m,
      grp, count(*) n,
      coalesce(sum(value), 0) / 100000.0 v
    from ptt_leads_base()
    where rg = any(p_rgs)
      and created >= make_date(p_cy, 4, 1)
      and created < make_date(p_cy + 1, 4, 1)
    group by 1, 2, 3, 4) x), '[]') end;
$$;
grant execute on function public.asm_pipe(int, text[], text)
  to anon, authenticated;
