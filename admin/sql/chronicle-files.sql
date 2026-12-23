-- Members-only files: the private bucket "chronicle-files".
--
-- Run once in Supabase: Dashboard > SQL Editor > New query, paste, Run.
-- Safe to run again. Needs admin/sql/access.sql first (it defines
-- chronicle_role, is_chronicle_member, is_chronicle_storyteller).
--
-- Layout, first folder = the chronicle's id:
--   <chronicle>/data/npcs.json, players.json, documents.json, maps.json, resources.json
--   <chronicle>/assets/img/...         portraits (same paths as the data files use)
--   <chronicle>/assets/resources/...   handouts, documents and maps
--   <chronicle>/workshop/...           files the Storyteller uploads in the workshop
--
-- Nothing in this bucket has a public link. A signed-in member of the
-- chronicle gets short-lived links (an hour) when a page needs them;
-- anyone else gets nothing, even with a link that has expired.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chronicle-files', 'chronicle-files', false, 26214400,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml',
              'application/pdf', 'text/html', 'application/json', 'text/plain', 'text/markdown'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The world's builder may also manage a chronicle in their world.
create or replace function public.can_manage_chronicle_files(p_chronicle text) returns boolean
language sql stable security definer set search_path = public
as $$
  select is_chronicle_storyteller(p_chronicle)
      or exists (select 1 from chronicles c join worlds w on w.id = c.world
                 where c.id = p_chronicle and w.created_by = my_email() and my_email() <> '')
$$;
grant execute on function public.can_manage_chronicle_files(text) to authenticated;

drop policy if exists "Members read chronicle files"       on storage.objects;
drop policy if exists "Storytellers add chronicle files"    on storage.objects;
drop policy if exists "Storytellers change chronicle files" on storage.objects;
drop policy if exists "Storytellers remove chronicle files" on storage.objects;

create policy "Members read chronicle files" on storage.objects for select to authenticated
  using (bucket_id = 'chronicle-files'
         and (public.is_chronicle_member(split_part(name, '/', 1))
              or public.can_manage_chronicle_files(split_part(name, '/', 1))));
create policy "Storytellers add chronicle files" on storage.objects for insert to authenticated
  with check (bucket_id = 'chronicle-files' and public.can_manage_chronicle_files(split_part(name, '/', 1)));
create policy "Storytellers change chronicle files" on storage.objects for update to authenticated
  using (bucket_id = 'chronicle-files' and public.can_manage_chronicle_files(split_part(name, '/', 1)))
  with check (bucket_id = 'chronicle-files' and public.can_manage_chronicle_files(split_part(name, '/', 1)));
create policy "Storytellers remove chronicle files" on storage.objects for delete to authenticated
  using (bucket_id = 'chronicle-files' and public.can_manage_chronicle_files(split_part(name, '/', 1)));

-- Check: should list the four chronicles the site ships with.
select id, world, status from public.chronicles
 where id in ('dead-hand', 'crown-of-ice-and-bone', 'shrouded-campaign-one', 'the-last-garden-campaign-one');
