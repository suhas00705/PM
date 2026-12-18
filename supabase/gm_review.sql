-- 18-Dec-2026: GM Review tab – leads + potentials for a period, with each engineer's home region
-- (asm_se_target of the latest FY, else the region of most of his leads). Visits come from hy_visits_r.
create or replace function public.gm_review(p_from date, p_to date)
returns jsonb language sql stable security definer set search_path to 'public' as $$
with LB as materialized (select * from ptt_leads_base()),
DB as materialized (select * from ptt_deals_base()),
L as (select * from LB
      where (created at time zone 'Asia/Kolkata')::date between p_from and p_to),
D as (select * from DB
      where (created at time zone 'Asia/Kolkata')::date between p_from and p_to
         or closing between p_from and p_to),
own as (
  select owner from L union select owner from D
  union select owner from DB where sgrp = 'Open' and closing < current_date
        and created >= now() - interval '2 years'
  union select owner from zoho_meetings
        where start_at >= p_from - interval '1 month' and start_at < p_to + 1),
reg as (
  select hy_key(se) k, max(region) region from asm_se_target
  where fy = (select max(fy) from asm_se_target) group by 1),
lrg as (
  select hy_key(owner) k, mode() within group (order by rg) region
  from LB where created >= now() - interval '2 years' group by 1),
usr as (
  select hy_key(full_name) k, max(email) email from zoho_users
  where coalesce(active, true) group by 1)
select jsonb_build_object(
  'asof', now(), 'from', p_from, 'to', p_to,
  'people', (select coalesce(jsonb_agg(jsonb_build_array(o.owner,
               coalesce(r.region, l.region), r.region is not null, u.email)), '[]')
             from own o left join reg r on r.k = hy_key(o.owner)
               left join lrg l on l.k = hy_key(o.owner)
               left join usr u on u.k = hy_key(o.owner)
             where o.owner is not null),
  'leads', (select coalesce(jsonb_agg(jsonb_build_array(id,
              to_char(created at time zone 'Asia/Kolkata', 'YYYY-MM-DD'),
              rg, coalesce(owner, '(no owner)'), name, company,
              round(coalesce(value, 0) / 1e5, 2), grp, status, ptype,
              to_char(last_act at time zone 'Asia/Kolkata', 'YYYY-MM-DD'))
              order by created desc), '[]') from L),
  'stale', (select coalesce(jsonb_agg(jsonb_build_array(owner, rg, n, v, n180)), '[]')
            from (select coalesce(owner, '(no owner)') owner, rg, count(*) n,
                    round(sum(coalesce(value, 0)) / 1e5, 2) v,
                    count(*) filter (where last_act < now() - interval '180 days') n180
                  from LB
                  where grp in ('Untouched', 'Working', 'Qualified')
                    and created >= now() - interval '2 years'
                    and last_act < now() - interval '30 days'
                  group by 1, 2) s),
  'deals', (select coalesce(jsonb_agg(jsonb_build_array(id, name, account,
              coalesce(owner, '(no owner)'), rg, sgrp, stage, prob, closing,
              round(coalesce(amount, 0) / 1e5, 2),
              to_char(created at time zone 'Asia/Kolkata', 'YYYY-MM-DD'), ptype)
              order by amount desc nulls last), '[]') from D),
  'overdue', (select coalesce(jsonb_agg(jsonb_build_array(owner, rg, n, v, oldest)), '[]')
              from (select coalesce(owner, '(no owner)') owner, rg, count(*) n,
                      round(sum(coalesce(amount, 0)) / 1e5, 2) v, min(closing) oldest
                    from DB
                    where sgrp = 'Open' and closing < current_date
                      and created >= now() - interval '2 years'
                    group by 1, 2) o),
  'pipe', (select coalesce(jsonb_agg(jsonb_build_array(ym, rg, owner, n, a, w)), '[]')
           from (select to_char(closing, 'YYYY-MM') ym, rg,
                   coalesce(owner, '(no owner)') owner, count(*) n,
                   round(sum(coalesce(amount, 0)) / 1e5, 2) a,
                   round(sum(coalesce(amount, 0) * coalesce(prob, 0) / 100) / 1e5, 2) w
                 from DB
                 where sgrp = 'Open' and closing >= current_date
                   and closing < current_date + 180
                 group by 1, 2, 3) p));
$$;
grant execute on function public.gm_review(date, date) to anon, authenticated;
