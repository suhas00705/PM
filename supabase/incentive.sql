-- 31-Dec-2026 · Product Incentive tab (incentive.html)
-- pm_incentive(p_fy): invoice lines that earn (or missed)
-- the product incentive, plus FDP billing per invoice.
-- Rules: Product Wise Incentive table 2026-27.
-- Safe to run again. Reads only; changes no data.
create or replace function public.pm_incentive_calc(p_fy integer)
returns jsonb language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $f$
with i as materialized (
  select id, posting_date dt,
    extract(month from posting_date)::int m,
    doc_num::text doc, nullif(trim(oa_no), '') oa,
    coalesce(trim(card_name), '') cust,
    case lower(regexp_replace(trim(coalesce(slp_name, '')),
           '\s+', ' ', 'g'))
      when 'pancholi sachinkumar jayantkumar'
        then 'Pancholi Sachinkumar Jayanthkumar'
      when 'nagulapalli nagaraj' then 'Nagulapalli Naga Raj'
      when 'elmeasure marketing' then 'Elmeasure Marketing New'
      when '' then '-No Sales Employee-'
      else regexp_replace(trim(slp_name), '\s+', ' ', 'g')
    end se,
    region, coalesce(product_series, '') sr,
    coalesce(product_basket, '') bk,
    coalesce(model_id, '') md, coalesce(cat_code, '') cc,
    coalesce(description, '') ds,
    quantity q, price p, coalesce(line_total, 0) lt,
    coalesce(substring(description
      from '(\d{2,4}) ?A\M')::int, 0) amp
  from sales_lines
  where doc_type = 'INV' and fy_start = p_fy
    and quantity > 0 and price > 0),
-- breakers billed: same engineer, same customer, same month
brk as (
  select se, cust, m,
    sum(q) filter (where sr = 'ACB' and md ~ '^E[34]') acb,
    sum(q) filter (where md !~* 'access') b
  from i where sr in ('ACB', 'MCCB') group by 1, 2, 3),
-- Nanovip Cube: clamps on the same invoice are added
clamp as (
  select doc, cust, sum(lt) v from i
  where bk = 'Nano VIP' and md ilike '%clamp%'
  group by 1, 2),
cube as (
  select doc, cust, sum(q) q from i
  where md ilike 'nanovip cube' group by 1, 2),
c as (
  select i.*, x.it, x.minp, x.rate, x.up, x.cap
  from i
  left join brk on brk.se = i.se
    and brk.cust = i.cust and brk.m = i.m
  left join clamp cl on cl.doc = i.doc and cl.cust = i.cust
  left join cube cu on cu.doc = i.doc and cu.cust = i.cust
  cross join lateral (
    select 'PQ8800' it, 120000::numeric minp,
      case when p >= 200000 then 5000 else 2000 end rate,
      p up, null::numeric cap
    where cc ~* '^PQ88'
    union all
    select 'PQ8500', 65000,
      case when p >= 100000 then 2000 else 1000 end, p, null
    where cc ~* '^PQ85'
    union all
    select 'GMD', 18000, 500, p, null where sr = 'GMD'
    union all
    select 'SOL', 0, case when a <= 125 then 1000
      when a <= 630 then 2000 else 5000 end, p, null
    from (select substring(cc
      from '^ATS-(?:WS1|WN3)-(\d+)A')::int a) z
    where a > 63 and cc ~ 'WST[579]'
    union all
    select 'EG100', 6000, 1000, p, coalesce(brk.b, 0)
    where md = 'EG 100'
    union all
    select 'TEMP', 0, 2000, p, coalesce(brk.acb, 0)
    where md = 'TM 2700'
    union all
    select 'NANO1', 85000, 2000, p, null
    where md ilike 'nanovip one' and ds ~* '1000A|3000A'
    union all
    select 'CUBE', 175000, 3000,
      p + coalesce(cl.v, 0) / cu.q, null
    where md ilike 'nanovip cube'
    union all
    select 'LD3', 6000, 500, p, null where md = 'LD 2510D'
    union all
    select 'ACB', 0, 500, p, null
    where md ~ '^E[34](DL|SG)(MD|ED)'
    union all
    select 'MATS', 0,
      case when amp >= 2000 then 1000 else 500 end, p, null
    where (sr like 'ATeS Motorised%' or sr like 'CATS%')
      and amp between 800 and 3200
    union all
    select 'MCS', 0, 500, p, null
    where sr in ('MCS', 'MTS') and amp >= 800
    union all
    select 'EVON', 0, 250, p, null where md ilike 'EVON%'
  ) x),
-- units paid: never more than the breakers billed
d as (
  select c.*, case when cap is null then q
    else greatest(0, least(q, cap - coalesce(sum(q) over (
      partition by it, se, cust, m order by id
      rows between unbounded preceding
      and 1 preceding), 0))) end uq
  from c),
rg0 as (
  select distinct on (se) se, r from (
    select se, upper(trim(region)) r, count(*) n
    from i where region is not null group by 1, 2) z
  order by se, n desc, r),
tgt as (
  select distinct on (se) se, region from asm_se_target
  where fy = p_fy and se not ilike 'new se%'
  order by se, yearly desc, region)
select jsonb_build_object(
  'fy', p_fy,
  'asof', (select max(dt) from i),
  'lines', coalesce((select jsonb_agg(jsonb_build_array(
      it, dt, doc, oa, cust, se, null, md, left(ds, 90), q,
      round(up), minp, rate,
      case when up < minp then 0 else uq end,
      case when up < minp then 'low'
           when uq = 0 then 'pair' else 'ok' end)
      order by dt, doc, id) from d), '[]'),
  'fdp', coalesce((select jsonb_agg(jsonb_build_array(
      se, dt, doc, oa, cust, null, v, srs) order by dt, doc)
    from (select se, dt, doc, oa, cust, round(sum(lt)) v,
        string_agg(distinct sr, ', ') srs
      from i where bk = 'FDP'
      group by 1, 2, 3, 4, 5) z), '[]'),
  'region', coalesce((select jsonb_object_agg(s.se,
      replace(coalesce(t.region,
        rt_region_name(coalesce(g.r, ''), '', s.se)),
        'Other regions', 'Head Office'))
    from (select distinct se from i) s
    left join tgt t on t.se = s.se
    left join rg0 g on g.se = s.se), '{}'),
  'active', coalesce((select jsonb_agg(t.se order by t.se)
    from tgt t where exists
      (select 1 from i where i.se = t.se)), '[]'));
$f$;

create or replace function public.pm_incentive(p_fy integer)
returns jsonb language sql security definer
set search_path to 'public', 'pg_catalog'
as $f$ select rpc_cached('pm_incentive_calc', 's',
  array[quote_nullable(p_fy::text) || '::integer']) $f$;

revoke all on function public.pm_incentive_calc(integer)
  from public, anon, authenticated;
grant execute on function public.pm_incentive(integer)
  to anon, authenticated;

-- check: December 2026 lines and data date
select jsonb_array_length(j->'lines') lines,
  jsonb_array_length(j->'fdp') fdp, j->>'asof' asof
from (select pm_incentive(2026) j) z;
-- undo: drop function pm_incentive(integer);
--       drop function pm_incentive_calc(integer);
