-- =====================================================================
-- VisTectus — Host a World pitches
-- ---------------------------------------------------------------------
-- Run after admin/sql/access.sql (it uses is_admin()). Safe to run again.
-- The form on host/index.html posts to the host-pitch Edge Function
-- (supabase/functions/host-pitch), which checks the message, saves it
-- here with save_host_pitch(), and emails a copy to the PITCH_TO address.
-- Visitors cannot reach this table: only site admins read or delete.
-- =====================================================================

create table if not exists public.host_pitches (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  name          text not null check (char_length(name) between 1 and 120),
  email         text not null check (char_length(email) between 3 and 200),
  world         text not null check (char_length(world) between 1 and 160),
  system        text not null check (char_length(system) between 1 and 120),
  stage         text not null default '' check (char_length(stage) <= 60),
  pitch         text not null check (char_length(pitch) between 1 and 5000),
  links         text not null default '' check (char_length(links) <= 500),
  sender_hash   text not null default '',
  email_status  text not null default 'not sent' check (char_length(email_status) <= 200)
);
create index if not exists host_pitches_created on public.host_pitches (created_at desc);

alter table public.host_pitches enable row level security;
revoke all on public.host_pitches from anon, authenticated;
grant select, delete on public.host_pitches to authenticated;
grant select, insert, update on public.host_pitches to service_role;

drop policy if exists "Site admins read pitches" on public.host_pitches;
create policy "Site admins read pitches" on public.host_pitches
  for select to authenticated using (public.is_admin());
drop policy if exists "Site admins delete pitches" on public.host_pitches;
create policy "Site admins delete pitches" on public.host_pitches
  for delete to authenticated using (public.is_admin());

-- Saves one pitch, or says 'limit': at most 5 an hour from one sender and
-- 100 a day in all. may_email turns false after 20 emails in a day,
-- because sign-in links go out through the same mail account.
create or replace function public.save_host_pitch(
  p_name text, p_email text, p_world text, p_system text, p_stage text,
  p_pitch text, p_links text, p_sender text
) returns table (id uuid, may_email boolean)
language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('host_pitches'));
  if (select count(*) from public.host_pitches h
       where h.sender_hash = p_sender and h.created_at > now() - interval '1 hour') >= 5
     or (select count(*) from public.host_pitches h
          where h.created_at > now() - interval '1 day') >= 100 then
    raise exception 'limit';
  end if;
  return query
    with s as (
      insert into public.host_pitches (name, email, world, system, stage, pitch, links, sender_hash)
      values (p_name, p_email, p_world, p_system, p_stage, p_pitch, p_links, p_sender)
      returning host_pitches.id)
    select s.id, (select count(*) from public.host_pitches h
                   where h.created_at > now() - interval '1 day') < 20
      from s;
end $$;
revoke all on function public.save_host_pitch(text,text,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.save_host_pitch(text,text,text,text,text,text,text,text) to service_role;
