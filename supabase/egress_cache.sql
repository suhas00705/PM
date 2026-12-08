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
