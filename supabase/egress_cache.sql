-- Part 13A (08-Dec-2026, egress): one tiny "has anything changed?" stamp for the browser cache (pm-cache.js).
-- It changes whenever any row in a public table is inserted, updated or deleted.
create or replace function public.pm_ver_all()
returns text language sql stable security definer
set search_path = public, pg_catalog as $$
  select md5(coalesce(string_agg(relname || ':'
    || (n_tup_ins + n_tup_upd + n_tup_del), ','
    order by relname), ''))
  from pg_stat_user_tables
  where schemaname = 'public'
$$;

grant execute on function public.pm_ver_all()
  to anon, authenticated;

-- Part 13B (08-Dec-2026): stamp for the portal's "New data synced" notice.
-- Changes only when sales, leads or potentials really change (not on every sync run).
create or replace function public.pm_ver_data()
returns text language sql stable security definer
set search_path = public as $$
  select concat_ws('|',
    (select count(*) from sales_lines),
    (select round(sum(doc_total_fc)) from sales_lines),
    (select count(*) from leads_cache),
    (select max(modified_time) from leads_cache),
    (select count(*) from potentials_cache),
    (select max(modified_time) from potentials_cache))
$$;

grant execute on function public.pm_ver_data()
  to anon, authenticated;
