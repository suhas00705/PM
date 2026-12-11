-- Part 15A (11-Dec-2026): OEM Tracking → Customer-wise shows last year's running month in FULL.
-- pm_oem cuts last year's copy of the latest month at the same day; this returns only the
-- lines it cut (same OEM rules, same row shape), and the page adds them back.
create or replace function public.pm_oem_lyrest(p_cy int)
returns jsonb language plpgsql stable as $$
declare v_max date; v_cut date; v_res jsonb;
begin
  select max(posting_date) into v_max from sales_lines where fy_start = p_cy;
  if v_max is null then return '[]'::jsonb; end if;
  v_cut := (v_max - interval '1 year')::date;
  select coalesce(jsonb_agg(x), '[]') into v_res from (
    select doc_type as d, fy_start as fy, fy_month as m,
           coalesce(product_series, '(blank)') as s,
           coalesce(cat_code, '(no cat code)') as k,
           coalesce(card_name, '(blank)') as c,
           coalesce(account_type, '(blank)') as a,
           round(sum(coalesce(doc_total_fc, 0)), 2) as v,
           round(sum(coalesce(quantity, 0)), 2) as q
    from sales_lines s
    where fy_start = p_cy - 1
      and fy_month = extract(month from v_max)
      and posting_date > v_cut
      and (case when s.card_name = any(array(select ov_key from public.pm_card_override where ov_mode = 'OEM'))
                  or s.card_name || '|' || coalesce(s.product_basket, '') = any(array(select ov_key from public.pm_card_override where ov_mode = 'OEM_B')) then 'OEM'
                when coalesce(s.product_basket, '') = 'OEM'
                  and s.card_name = any(array(select ov_key from public.pm_card_override where ov_mode = 'EXCL')) then null
                else coalesce(s.product_basket, '(blank)') end) = 'OEM'
    group by 1, 2, 3, 4, 5, 6, 7) x;
  return v_res;
end;
$$;
grant execute on function public.pm_oem_lyrest(int) to anon, authenticated;
