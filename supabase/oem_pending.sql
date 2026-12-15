-- Part 18A (15-Dec-2026): OEM Tracking → "OEM pending orders vs FG stock".
-- One saved copy of the Drive file Pending_Orders_…xlsx (tabs PendingOrders-ELM&CBE&AHD + ADIGA), written every 2 h
-- by /api/lvs-stock?pending=1 (service key). The page reads only the OEM lines through oem_pending_get().
create table if not exists public.oem_pending_snap(
  id int primary key, synced_at timestamptz, file text, rows jsonb);
alter table public.oem_pending_snap enable row level security;
create or replace function public.oem_pending_get()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_object('synced_at', synced_at, 'file', file,
           'rows', coalesce((select jsonb_agg(r) from jsonb_array_elements(rows) r where (r->>22) = '1'), '[]'::jsonb))
         from oem_pending_snap where id = 1), jsonb_build_object('rows', '[]'::jsonb));
$$;
grant execute on function public.oem_pending_get() to anon, authenticated;
notify pgrst, 'reload schema';
