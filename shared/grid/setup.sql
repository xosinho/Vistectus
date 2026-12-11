-- =====================================================================
-- VISTECTUS — the Grid Map (every system, every chronicle)
-- ---------------------------------------------------------------------
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to run again. Needs admin/sql/access.sql first (it uses
-- is_chronicle_storyteller and is_chronicle_member).
--
--   grid_maps      one row per grid map: the uploaded layout, its size
--                  in squares (100 pixels = 1 square = 5 ft) and the
--                  tokens placed on it
--   'grid-maps'    a private storage bucket for the layouts, under
--                  '<chronicle id>/<map id>.jpg'
--
-- Who may do what (the database decides, the page only follows):
--   the chronicle's Storyteller / Dungeon Master sees every grid map and
--   adds, changes and deletes them; the chronicle's players see the ones
--   shown to them, and nothing else.
-- =====================================================================

create table if not exists public.grid_maps (
  id          text primary key check (id ~ '^[a-z0-9-]{4,60}$'),
  chronicle   text not null,
  name        text not null check (char_length(name) between 1 and 120),
  image_path  text not null unique,
  cols        integer not null check (cols between 1 and 80),
  rows        integer not null check (rows between 1 and 80),
  tokens      jsonb not null default '[]'::jsonb
              check (jsonb_typeof(tokens) = 'array' and pg_column_size(tokens) < 262144),
  revealed    boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists grid_maps_chronicle_idx on public.grid_maps (chronicle);

alter table public.grid_maps enable row level security;
grant select, insert, update, delete on public.grid_maps to authenticated;

drop policy if exists "Members see shown grid maps"   on public.grid_maps;
drop policy if exists "Storytellers add grid maps"    on public.grid_maps;
drop policy if exists "Storytellers change grid maps" on public.grid_maps;
drop policy if exists "Storytellers remove grid maps" on public.grid_maps;
create policy "Members see shown grid maps" on public.grid_maps for select to authenticated
  using (public.is_chronicle_storyteller(chronicle) or (revealed and public.is_chronicle_member(chronicle)));
create policy "Storytellers add grid maps" on public.grid_maps for insert to authenticated
  with check (public.is_chronicle_storyteller(chronicle) and split_part(image_path, '/', 1) = chronicle);
create policy "Storytellers change grid maps" on public.grid_maps for update to authenticated
  using (public.is_chronicle_storyteller(chronicle))
  with check (public.is_chronicle_storyteller(chronicle) and split_part(image_path, '/', 1) = chronicle);
create policy "Storytellers remove grid maps" on public.grid_maps for delete to authenticated
  using (public.is_chronicle_storyteller(chronicle));


-- ------------------------------------------------------------- images

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('grid-maps', 'grid-maps', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
                                allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Shown grid maps can be seen"  on storage.objects;
drop policy if exists "Storytellers upload grid maps" on storage.objects;
drop policy if exists "Storytellers remove grid maps" on storage.objects;
create policy "Shown grid maps can be seen" on storage.objects for select to authenticated
  using (bucket_id = 'grid-maps' and (
           public.is_chronicle_storyteller(split_part(name, '/', 1))
           or exists (select 1 from public.grid_maps m
                       where m.image_path = objects.name and m.revealed
                         and public.is_chronicle_member(m.chronicle))));
create policy "Storytellers upload grid maps" on storage.objects for insert to authenticated
  with check (bucket_id = 'grid-maps' and public.is_chronicle_storyteller(split_part(name, '/', 1)));
create policy "Storytellers remove grid maps" on storage.objects for delete to authenticated
  using (bucket_id = 'grid-maps' and public.is_chronicle_storyteller(split_part(name, '/', 1)));
