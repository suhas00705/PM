-- rpc_cache.sql · 31-Dec-2026 – "Could not load data … statement timeout" fix.
-- 1) The heavy report functions keep their last result in table rpc_cache and answer from it in milliseconds.
-- 2) A job every minute (pg_cron) works the results out again after new data has synced, so nobody waits for it.
-- 3) The "has anything changed?" checks read Postgres' own change counters instead of adding up all sales lines.
-- The original functions are kept unchanged as <name>_calc. To change one later: create or replace <name>_calc.
-- UNDO: part 5 at the end.

-- ---------- part 1: table + helpers ----------
create table if not exists public.rpc_cache (
  key text primary key, grp text not null, fn text not null,
  ver text not null, val jsonb, at timestamptz not null default now(),
  used_at timestamptz not null default now(), ms int);
create table if not exists public.rpc_cache_seen (id int primary key, ver text, at timestamptz);
alter table public.rpc_cache enable row level security;
alter table public.rpc_cache_seen enable row level security;
revoke all on public.rpc_cache, public.rpc_cache_seen from anon, authenticated;

-- change stamp of the data: 's' = sales tables, 'b' = sales + leads + potentials + pending
create or replace function public.rpc_data_ver(p_grp text) returns text
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(string_agg(relname || (n_tup_ins + n_tup_upd + n_tup_del), ',' order by relname), '')
         || case when p_grp = 's' then '' else '|' || (now() at time zone 'Asia/Kolkata')::date::text end
  from pg_stat_user_tables
  where schemaname = 'public' and relname = any (
    array['sales_lines', 'pm_oem_accounts', 'pm_oem_excluded', 'sales_lines_ob_dups']
    || case when p_grp = 's' then array[]::text[] else
       array['leads_cache', 'potentials_cache', 'lead_lines', 'pot_lines', 'pending_orders', 'pending_snap',
             'oa_deal_link', 'lead_conv', 'engineers_cache', 'zoho_users', 'st_focus_products', 'asm_se_target'] end);
$$;

create or replace function public.rpc_cached(p_fn text, p_grp text, p_args text[]) returns jsonb
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare
  k text := p_fn || '(' || array_to_string(p_args, ', ') || ')';
  v text; c rpc_cache; r jsonb; t0 timestamptz;
begin
  v := (select xmin::text from pg_proc where pronamespace = 'public'::regnamespace and proname = p_fn limit 1)
       || '|' || rpc_data_ver(p_grp);
  select * into c from rpc_cache where key = k;
  if found then
    if c.used_at < now() - interval '1 hour' then
      update rpc_cache set used_at = now() where key = (select key from rpc_cache where key = k for update skip locked);
    end if;
    -- same data, or worked out in the last 3 hours (the minute job is about to refresh it)
    if c.ver = v or (split_part(c.ver, '|', 1) = split_part(v, '|', 1) and c.at > now() - interval '3 hours') then
      return c.val; end if;
  end if;
  -- only one session works a result out; the others wait for it instead of repeating the work
  perform pg_advisory_xact_lock(hashtextextended(k, 7));
  select * into c from rpc_cache where key = k;
  if found and (c.ver = v or (split_part(c.ver, '|', 1) = split_part(v, '|', 1)
                             and c.at > clock_timestamp() - interval '2 minutes')) then return c.val; end if;
  t0 := clock_timestamp();
  execute 'select public.' || k into r;
  insert into rpc_cache as x (key, grp, fn, ver, val, at, used_at, ms)
  values (k, p_grp, p_fn, v, r, clock_timestamp(), now(), extract(epoch from clock_timestamp() - t0) * 1000)
  on conflict (key) do update set ver = excluded.ver, val = excluded.val, at = excluded.at,
    used_at = excluded.used_at, ms = excluded.ms;
  return r;
end $$;

-- every minute: once a sync has finished (nothing changed for a minute), refresh the results people used lately
create or replace function public.rpc_cache_warm(p_secs int default 45) returns text
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_all text := rpc_data_ver('b'); s text; c record; v text; r jsonb; t0 timestamptz := clock_timestamp();
  t1 timestamptz; n int := 0; vs text; vb text;
begin
  if not pg_try_advisory_xact_lock(770031) then return 'busy'; end if;
  select ver into s from rpc_cache_seen where id = 1;
  if s is distinct from v_all then
    insert into rpc_cache_seen values (1, v_all, now()) on conflict (id) do update set ver = excluded.ver, at = excluded.at;
    -- data is still being written: wait for the next minute, but never longer than 20 minutes
    if exists (select 1 from rpc_cache where at > now() - interval '20 minutes') then return 'data changing'; end if;
  end if;
  delete from rpc_cache where used_at < now() - interval '3 days';
  vs := rpc_data_ver('s'); vb := v_all;
  for c in select x.key, x.grp, x.fn from rpc_cache x order by x.at loop
    exit when clock_timestamp() - t0 > make_interval(secs => p_secs);
    v := (select xmin::text from pg_proc where pronamespace = 'public'::regnamespace and proname = c.fn limit 1)
         || '|' || case when c.grp = 's' then vs else vb end;
    continue when exists (select 1 from rpc_cache y where y.key = c.key and y.ver = v);
    continue when not pg_try_advisory_xact_lock(hashtextextended(c.key, 7));
    t1 := clock_timestamp();
    begin
      execute 'select public.' || c.key into r;
      update rpc_cache set ver = v, val = r, at = clock_timestamp(),
        ms = extract(epoch from clock_timestamp() - t1) * 1000 where key = c.key;
      n := n + 1;
    exception when others then
      raise warning 'rpc_cache_warm %: %', c.key, sqlerrm;
    end;
  end loop;
  return n || ' refreshed';
end $$;
revoke all on function public.rpc_cached(text, text, text[]) from public, anon, authenticated;
revoke all on function public.rpc_cache_warm(int) from public, anon, authenticated;
revoke all on function public.rpc_data_ver(text) from public, anon, authenticated;

-- ---------- part 2: put the cache in front of the heavy functions ----------
do $do$
declare g record; f record; args text; res text;
begin
  for g in select * from (values
    ('prd_cube','s'), ('ptt_cube','s'), ('pm_tracking','s'), ('rt_backlog','s'), ('pm_growth_c','s'),
    ('pm_series_growth_c','s'), ('pm_oem','s'),
    ('prd_pipe','b'), ('prd_leads_d','b'), ('prd_leads_l','b'), ('rt_won','b'), ('rt_pend','b'),
    ('asm_pipe','b'), ('ptt_demand','b'), ('st_cube','b'), ('lvs_pending','b')) x(n, grp)
  loop
    select p.oid, p.proname, pg_get_function_identity_arguments(p.oid) ia, pg_get_function_arguments(p.oid) fa,
           p.proargnames, p.proargtypes into f
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = g.n;
    if not found then raise notice 'skipped %, not found', g.n; continue; end if;
    if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = g.n || '_calc') then
      raise notice 'skipped %, already cached', g.n; continue; end if;
    select string_agg(format('quote_nullable(%I::text) || %L', nm, '::' || format_type(ty, null)), ', ' order by o)
      into args from unnest(f.proargnames, f.proargtypes::oid[]) with ordinality u(nm, ty, o);
    execute format('alter function public.%I(%s) rename to %I', g.n, f.ia, g.n || '_calc');
    execute format('create function public.%I(%s) returns jsonb language sql volatile security definer '
      || 'set search_path to ''public'', ''pg_catalog'' as $w$ select rpc_cached(%L, %L, array[%s]) $w$',
      g.n, f.fa, g.n || '_calc', g.grp, args);
    execute format('grant execute on function public.%I(%s) to anon, authenticated, service_role', g.n, f.ia);
    execute format('revoke execute on function public.%I(%s) from public, anon, authenticated', g.n || '_calc', f.ia);
  end loop;
end $do$;

-- ---------- part 3: cheap "has anything changed?" checks ----------
create or replace function public.pm_data_version() returns text
language sql stable security definer set search_path to 'public' as $$ select md5(rpc_data_ver('s')) $$;
create or replace function public.pm_ver_all() returns text
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select md5(coalesce(string_agg(relname || ':' || (n_tup_ins + n_tup_upd + n_tup_del), ',' order by relname), '')
         || coalesce((select max(at)::text from rpc_cache), ''))
  from pg_stat_user_tables where schemaname = 'public'
    and relname not in ('rpc_cache', 'rpc_cache_seen', 'cron_2h_log', 'app_otp', 'app_push', 'push_sent', 'app_users', 'rx_log')
$$;
-- same answer as before, added up once per sync instead of on every call
create or replace function public.pm_ver_data_calc() returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select to_jsonb(concat_ws('|',
    (select count(*) from sales_lines), (select round(sum(doc_total_fc)) from sales_lines),
    (select count(*) from leads_cache), (select max(modified_time) from leads_cache),
    (select count(*) from potentials_cache), (select max(modified_time) from potentials_cache)))
$$;
revoke all on function public.pm_ver_data_calc() from public, anon, authenticated;
create or replace function public.pm_ver_data() returns text
language sql volatile security definer set search_path to 'public' as $$
  select rpc_cached('pm_ver_data_calc', 'b', array[]::text[]) #>> '{}' $$;

-- ---------- part 4: the minute job ----------
create extension if not exists pg_cron;
select cron.schedule('rpc_cache_warm', '* * * * *', 'select public.rpc_cache_warm()');
notify pgrst, 'reload schema';

-- ---------- part 5: UNDO (run only to go back) ----------
-- select cron.unschedule('rpc_cache_warm');
-- do $$ declare f record; begin
--   for f in select p.proname n, pg_get_function_identity_arguments(p.oid) a from pg_proc p
--     where p.pronamespace = 'public'::regnamespace and p.proname like '%\_calc' and p.proname <> 'pm_ver_data_calc' loop
--     execute format('drop function public.%I(%s)', left(f.n, -5), f.a);
--     execute format('alter function public.%I(%s) rename to %I', f.n, f.a, left(f.n, -5));
--     execute format('grant execute on function public.%I(%s) to anon, authenticated', left(f.n, -5), f.a);
--   end loop; end $$;
