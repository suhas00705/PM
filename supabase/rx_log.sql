-- Part 17A (14-Dec-2026): who generated which consultant prescription (Competitor Analysis → 📄 Prescription).
-- Insert-only from the page (anon key); nobody can read it from the browser. Read it in Supabase or via SQL.
create table if not exists public.rx_log(
  id bigserial primary key, at timestamptz default now(),
  ref text, family text, model text, rating text, project text, consultant text, attention text,
  prepared_by text, contact text, clauses int, key_clauses int, sections text[], user_agent text);
alter table public.rx_log enable row level security;
drop policy if exists rx_log_insert on public.rx_log;
create policy rx_log_insert on public.rx_log for insert to anon, authenticated with check (true);
grant insert on public.rx_log to anon, authenticated;
grant usage, select on sequence public.rx_log_id_seq to anon, authenticated;
