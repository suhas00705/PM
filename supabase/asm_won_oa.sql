-- Part 12A: closed-won potentials with their OA status
-- (pending = won in Zoho but no OA linked yet)
create or replace function public.asm_won_oa(
  p_cy int, p_rgs text[], p_months int[], p_se text)
returns jsonb language sql stable security definer
set search_path = public as $$
with w as (
  select id, name, account, owner, rg,
         amount, closing
  from ptt_deals_base()
  where sgrp = 'Won' and rg = any(p_rgs)
    and closing >= make_date(p_cy, 4, 1)
    and closing < make_date(p_cy + 1, 4, 1)
    and (coalesce(cardinality(p_months), 0) = 0
         or extract(month from closing)::int
            = any(p_months))
    and (p_se is null
         or lower(btrim(owner)) = lower(btrim(p_se)))),
o as (
  select deal_id, count(*) n,
    string_agg(coalesce(sap_oa_no, 'Zoho OA'), ', '
               order by oa_date) nos,
    max(so_id) so_id,
    sum(case when grand_total::text ~ '^-?[0-9.]+$'
        then grand_total::text::numeric else 0 end) gt
  from oa_deal_link
  where deal_id in (select id from w)
    and coalesce(status, '') !~* 'cancel'
  group by deal_id)
select coalesce(jsonb_agg(jsonb_build_array(
    w.id, w.name, w.account, w.owner, w.rg,
    round(w.amount / 100000.0, 3), w.closing,
    coalesce(o.n, 0), o.nos,
    round(coalesce(o.gt, 0) / 100000.0, 3), o.so_id)
  order by w.amount desc), '[]')
from w left join o on o.deal_id = w.id;
$$;

grant execute on function
  public.asm_won_oa(int, text[], int[], text)
  to anon, authenticated;
