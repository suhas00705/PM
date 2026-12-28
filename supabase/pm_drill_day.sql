-- 28-Dec-2026: Products tab daily view – the OB / invoice pop-up for one day (same output as pm_drill)
create or replace function public.pm_drill_day(p_fy integer, p_doc text, p_months integer[], p_items jsonb,
  p_day date, p_rg text default null, p_sr text default null)
returns jsonb language sql stable as $$
with b as materialized (
  select * from pm_drill_base(p_fy, p_doc, p_months, p_items) where dt = p_day),
f as materialized (
  select * from b where (p_rg is null or rg = p_rg) and (p_sr is null or sr = p_sr)),
d as (
  select doc_num, min(dt) dt, min(card) card, mode() within group (order by rg) rg,
         count(distinct sr) ns, (array_agg(sr order by v desc))[1] top_sr, sum(q) q, sum(v) v
  from f group by doc_num)
select jsonb_build_object(
  'tot', (select jsonb_build_object('v', round(coalesce(sum(v), 0), 2), 'q', round(coalesce(sum(q), 0), 0),
      'docs', count(distinct doc_num), 'cust', count(distinct card), 'regions', count(distinct rg),
      'series', count(distinct sr)) from b),
  'reg', (select coalesce(jsonb_agg(jsonb_build_array(rg, n, round(q, 0), round(v, 2)) order by v desc), '[]')
          from (select rg, count(distinct doc_num) n, sum(q) q, sum(v) v from b group by rg) x),
  'ser', (select coalesce(jsonb_agg(jsonb_build_array(sr, round(q, 0), round(v, 2)) order by v desc), '[]')
          from (select sr, sum(q) q, sum(v) v from b group by sr) x),
  'docs_n', (select count(*) from d),
  'docs_v', (select round(coalesce(sum(v), 0), 2) from d),
  'docs', (select coalesce(jsonb_agg(jsonb_build_array(doc_num, dt, card, rg, top_sr, ns, round(q, 0), round(v, 2))
            order by v desc), '[]') from (select * from d order by v desc limit 400) x));
$$;
grant execute on function public.pm_drill_day(integer, text, integer[], jsonb, date, text, text) to anon, authenticated;
