-- Part 17B (14-Dec-2026): Competitor Analysis → Field intelligence (uploads by sales engineers, AI-read, PM-approved).
-- Files go to the private Storage bucket "comp-uploads"; only the server (service key) reads or writes it.
create table if not exists public.comp_uploads(
  id bigserial primary key, at timestamptz default now(),
  by_email text, by_name text, kind text, brand text, model text, family_id text, note text,
  file_path text, file_name text, mime text, size int,
  status text default 'pending', ai jsonb,
  reviewed_by text, reviewed_at timestamptz, review_note text);
create index if not exists comp_uploads_status on public.comp_uploads(status, at desc);
alter table public.comp_uploads enable row level security;
insert into storage.buckets (id, name, public, file_size_limit)
values ('comp-uploads', 'comp-uploads', false, 15728640)
on conflict (id) do nothing;
