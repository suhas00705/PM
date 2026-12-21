-- 21-Dec-2026: Products tab – day-wise order booking / invoicing of a period (same family rules as prd_cube)
create or replace function public.prd_daily(p_from date, p_to date)
returns jsonb language sql stable as $$
with ov as materialized (
  select array(select ov_key from pm_card_override where ov_mode = 'OEM') oem,
         array(select ov_key from pm_card_override where ov_mode = 'OEM_B') oemb,
         array(select ov_key from pm_card_override where ov_mode = 'EXCL') excl),
src as (
  select s.doc_type d, s.posting_date pd,
    (coalesce(s.account_type, '') = 'Govt Projects'
     or upper(trim(coalesce(s.region, ''))) = 'GOVT PROJECTS'
     or upper(trim(coalesce(s.se_reg, ''))) = 'GOVT PROJECTS') gov,
    case when s.card_name = any(ov.oem) then 'OEM'
         when s.card_name || '|' || coalesce(s.product_basket, '') = any(ov.oemb) then 'OEM'
         when coalesce(s.product_basket, '') = 'OEM' and s.card_name = any(ov.excl) then null
         else coalesce(nullif(trim(s.product_basket), ''), '(blank)') end eb,
    upper(trim(coalesce(s.product_series, ''))) in ('MTS', 'MCS') mts,
    coalesce(s.doc_total_fc, 0) v
  from sales_lines s cross join ov
  where s.posting_date between p_from and p_to),
t as (
  select d, pd, case when mts and eb <> 'OEM' then 'ATES' else prd_fam(eb, gov) end f, v
  from src where eb is not null)
select jsonb_build_object('from', p_from, 'to', p_to,
  'rows', (select coalesce(jsonb_agg(jsonb_build_array(case when d = 'OB' then 0 else 1 end,
             pd, f, round(sum_v / 1e5, 3))), '[]')
           from (select d, pd, f, sum(v) sum_v from t group by 1, 2, 3) g));
$$;
grant execute on function public.prd_daily(date, date) to anon, authenticated;
