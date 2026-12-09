-- Part 14A (09-Dec-2026): saved answers of Competitor Analysis → "Search the web" (lib/compWeb.js).
-- Only the server (service key) reads and writes it.
create table if not exists public.comp_web (
  qkey text primary key,
  q text,
  result jsonb,
  created_at timestamptz default now()
);
alter table public.comp_web enable row level security;
