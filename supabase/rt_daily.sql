-- 28-Dec-2026: Region Tracking pop-up – day-wise OB / invoicing of one region with OA / invoice details
-- (same region, OEM and basket rules as ptt_base, so the month total matches the region card)
-- 29-Dec-2026: p_rg = '__ALL__' gives every region; each OA row carries its region (9th item)
create or replace function public.rt_daily(p_rg text, p_doc text, p_from date, p_to date)
returns jsonb language sql stable security definer set search_path to 'public' as $$
with ov as materialized (
  select array(select ov_key from pm_card_override where ov_mode = 'OEM') oem,
         array(select ov_key from pm_card_override where ov_mode = 'OEM_B') oemb,
         array(select ov_key from pm_card_override where ov_mode = 'EXCL') excl),
cust_region as materialized (
  select distinct on (card_name) card_name, region
  from (select card_name, region, sum(abs(coalesce(doc_total_fc, 0))) v
        from sales_lines where doc_type = 'OB' and region is not null and card_name is not null
        group by 1, 2) x
  order by card_name, v desc),
src as (
  select s.doc_num, s.posting_date pd, s.card_name, s.account_type, s.slp_name,
    coalesce(s.doc_total_fc, 0) v, coalesce(s.quantity, 0) q,
    coalesce(nullif(trim(s.product_series), ''), '(no series)') sr,
    upper(trim(coalesce(case when s.doc_type = 'OB' then s.region else coalesce(c.region, s.region) end, ''))) ur,
    case when s.card_name = any(ov.oem) then 'OEM'
         when s.card_name || '|' || coalesce(s.product_basket, '') = any(ov.oemb) then 'OEM'
         when coalesce(s.product_basket, '') = 'OEM' and s.card_name = any(ov.excl) then null
         else coalesce(nullif(trim(s.product_basket), ''), '(blank)') end eb
  from sales_lines s cross join ov
  left join cust_region c on s.doc_type <> 'OB' and c.card_name = s.card_name
  where s.doc_type = p_doc and s.posting_date between p_from and p_to),
t as (
  select doc_num, pd, card_name, account_type, v, q, sr, rg,
    regexp_replace(eb, '\s+', ' ', 'g') bk
  from (select src.*, rt_region_name(ur, eb, slp_name) rg
        from src where eb is not null) a
  where (p_rg = '__ALL__' and rg is not null) or rg = p_rg),
dd as (
  select doc_num, rg, min(pd) pd, min(card_name) card, min(account_type) at,
         (array_agg(bk order by v desc))[1] bk, sum(q) q, sum(v) v,
         (select jsonb_agg(jsonb_build_array(sr, round(sq, 0), round(sv / 1e5, 2)) order by sv desc)
          from (select t2.sr, sum(t2.q) sq, sum(t2.v) sv from t t2 where t2.doc_num = t.doc_num and t2.rg = t.rg
                group by 1) z) srs
  from t group by doc_num, rg)
select jsonb_build_object('rg', p_rg, 'doc', p_doc, 'from', p_from, 'to', p_to,
  'days', (select coalesce(jsonb_agg(jsonb_build_array(pd, n, round(v / 1e5, 2)) order by pd), '[]')
           from (select pd, count(*) n, sum(v) v from dd group by pd) x),
  'docs', (select coalesce(jsonb_agg(jsonb_build_array(doc_num, pd, card, at, bk,
              round(q, 0), round(v / 1e5, 2), srs, rg)
            order by pd desc, v desc), '[]') from dd));
$$;
grant execute on function public.rt_daily(text, text, date, date) to anon, authenticated;
