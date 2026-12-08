-- Sales Review: click a product basket tile -> OAs (or invoices) with qty + value,
-- each with its product-series lines. Uses asm_lines_q (Part 8A).
-- Run PART 11A. Safe to re-run.

-- ============ PART 11A of 1 : function ============
create or replace function public.asm_basket_docs(
  p_cy int, p_rgs text[], p_doc text,
  p_months int[], p_baskets text[])
returns jsonb language sql stable security definer
set search_path = public as $$
with l as materialized (
  select doc, pdate, card, rg, se, sr, q, v, zid
  from asm_lines_q(p_cy)
  where d = p_doc and rg = any(p_rgs)
    and bk = any(p_baskets)
    and (coalesce(cardinality(p_months), 0) = 0
         or m = any(p_months))),
s as (
  select doc, sr, sum(q) q, sum(v) v
  from l group by 1, 2),
d as (
  select doc, min(pdate) dt, min(card) card, min(rg) rg,
    min(se) se, sum(q) q, sum(v) v, max(zid) zid
  from l group by doc
  order by sum(v) desc limit 500)
select jsonb_build_object(
  'docs', coalesce((select jsonb_agg(jsonb_build_array(
      d.doc, d.dt, d.card, d.rg, d.se, round(d.q, 2),
      round(d.v, 4), d.zid,
      (select jsonb_agg(jsonb_build_array(s.sr,
         round(s.q, 2), round(s.v, 4)) order by s.v desc)
       from s where s.doc = d.doc))
      order by d.v desc) from d), '[]'),
  'n', (select count(distinct doc) from l),
  'series', coalesce((select jsonb_agg(jsonb_build_array(
      sr, round(q, 2), round(v, 4), n) order by v desc)
    from (select sr, sum(q) q, sum(v) v,
            count(distinct doc) n
          from l group by sr) x), '[]'));
$$;
grant execute on function
  public.asm_basket_docs(int, text[], text, int[], text[])
  to anon, authenticated;

-- check: should return a number > 0
-- select jsonb_array_length(asm_basket_docs(2026,
--   array['Karnataka'], 'OB', array[11],
--   array['Panel Meters'])->'docs');
