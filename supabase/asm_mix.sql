-- PART 8A: asm_lines_q = asm_lines + product series + qty
-- (asm_lines itself is not changed). Safe to re-run.
create or replace function public.asm_lines_q(p_cy int)
returns table(d text, m int, pdate date, doc text,
  card text, rg text, se text, bk text, v numeric,
  zid text, sr text, q numeric)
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
    s.zoho_parent_id, s.product_series, s.quantity,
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
  s.zoho_parent_id,
  coalesce(nullif(regexp_replace(trim(
    s.product_series), '\s+', ' ', 'g'), ''),
    '(blank)'),
  coalesce(s.quantity, 0)
from src s
where s.eb is not null;
$$;
grant execute on function public.asm_lines_q(int)
  to anon, authenticated;

-- PART 8B: asm_mix = OB/INV by month x region x basket
-- x series, value (Rs L) and qty. Used by Sales Review.
create or replace function public.asm_mix(
  p_cy int, p_rgs text[])
returns jsonb language sql stable security definer
set search_path = public as $$
select coalesce(jsonb_agg(jsonb_build_array(
  d, m, rg, bk, sr, round(q, 2), round(v, 4))), '[]')
from (
  select d, m, rg, bk, sr, sum(q) q, sum(v) v
  from asm_lines_q(p_cy)
  where rg = any(p_rgs)
  group by 1, 2, 3, 4, 5) x;
$$;
grant execute on function public.asm_mix(int, text[])
  to anon, authenticated;

-- PART 8C (check): should return a number > 0
-- select jsonb_array_length(asm_mix(2026,
--   array['Karnataka']));
