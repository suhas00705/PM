-- OEM Tracking data. 29-Dec-2026: items also carry the SAP item code ('i') for the model tables.
CREATE OR REPLACE FUNCTION public.pm_oem(p_cy integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare v_max date; v_cut date; v_res jsonb;
begin
  select max(posting_date) into v_max from sales_lines where fy_start = p_cy;
  v_cut := case when v_max is null then null else (v_max - interval '1 year')::date end;
  select jsonb_build_object(
    'cy', p_cy, 'base', p_cy - 1, 'max_date', v_max, 'base_cut', v_cut,
    'fys', (select coalesce(jsonb_agg(f order by f desc), '[]') from (select distinct fy_start as f from sales_lines) x),
    'last_sync', (select jsonb_build_object('at', finished_at, 'status', status) from sales_sync_log order by id desc limit 1),
    'items', (select coalesce(jsonb_object_agg(k, jsonb_build_object('m', m, 'n', n, 'i', i)), '{}') from (
      select coalesce(cat_code, '(no cat code)') as k,
             mode() within group (order by nullif(trim(model_id), '')) as m,
             mode() within group (order by nullif(trim(description), '')) as n,
             mode() within group (order by nullif(trim(item_code), '')) as i
      from sales_lines s
      where s.fy_start in (p_cy, p_cy - 1) and (case when s.card_name = any(array(select ov_key from public.pm_card_override where ov_mode = 'OEM')) or s.card_name || '|' || coalesce(s.product_basket,'') = any(array(select ov_key from public.pm_card_override where ov_mode = 'OEM_B')) then 'OEM' when coalesce(s.product_basket,'') = 'OEM' and s.card_name = any(array(select ov_key from public.pm_card_override where ov_mode = 'EXCL')) then null else coalesce(s.product_basket, '(blank)') end) = 'OEM' group by 1) i),
    'rows', (select coalesce(jsonb_agg(x), '[]') from (
      select doc_type as d, fy_start as fy, fy_month as m,
             coalesce(product_series, '(blank)') as s,
             coalesce(cat_code, '(no cat code)') as k,
             coalesce(card_name, '(blank)') as c,
             coalesce(account_type, '(blank)') as a,
             round(sum(coalesce(doc_total_fc, 0)), 2) as v,
             round(sum(coalesce(quantity, 0)), 2) as q
      from sales_lines s
      where fy_start in (p_cy, p_cy - 1)
        and (case when s.card_name = any(array(select ov_key from public.pm_card_override where ov_mode = 'OEM')) or s.card_name || '|' || coalesce(s.product_basket,'') = any(array(select ov_key from public.pm_card_override where ov_mode = 'OEM_B')) then 'OEM' when coalesce(s.product_basket,'') = 'OEM' and s.card_name = any(array(select ov_key from public.pm_card_override where ov_mode = 'EXCL')) then null else coalesce(s.product_basket, '(blank)') end) = 'OEM'
        and not (fy_start = p_cy - 1 and v_max is not null
                 and fy_month = extract(month from v_max) and posting_date > v_cut)
      group by 1, 2, 3, 4, 5, 6, 7) x)
  ) into v_res;
  return v_res;
end;
$function$;
