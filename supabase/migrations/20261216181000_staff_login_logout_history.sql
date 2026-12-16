-- Login and logout history for every staff member.
--
-- Brought over from the TWIGA app (asked there on 2026-12-14): see when each
-- user logs in and logs out.
-- staff_profiles.last_login_at only keeps the latest login, so every sign-in
-- and sign-out is now kept as a row here. The app writes them through
-- record_staff_session_event() right after a successful sign-in and just
-- before signing out; the staff member and time come from the server, never
-- from the browser. Closing the browser without pressing Log out records no
-- logout. Admins see the history under Staff Management.

create table if not exists public.staff_login_events (
  id bigint generated always as identity primary key,
  staff_id uuid not null references public.staff_profiles(id) on delete cascade,
  staff_name text not null,
  event text not null check (event in ('LOGIN', 'LOGOUT')),
  occurred_at timestamptz not null default now(),
  user_agent text
);
create index if not exists staff_login_events_staff_idx
  on public.staff_login_events(staff_id, occurred_at desc);
create index if not exists staff_login_events_time_idx
  on public.staff_login_events(occurred_at desc);

alter table public.staff_login_events enable row level security;
revoke all on public.staff_login_events from public, anon, authenticated;
grant select on public.staff_login_events to authenticated;
drop policy if exists "admins read login history" on public.staff_login_events;
create policy "admins read login history" on public.staff_login_events
  for select to authenticated using ((select public.is_staff_admin()));

create or replace function public.record_staff_session_event(p_event text, p_user_agent text default null)
returns public.staff_login_events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_name text;
  v_row public.staff_login_events%rowtype;
begin
  if p_event not in ('LOGIN', 'LOGOUT') then
    raise exception 'Unsupported session event.';
  end if;
  select name into v_name from public.staff_profiles where id = v_actor;
  if v_name is null then
    raise exception 'A staff session is required.';
  end if;
  insert into public.staff_login_events (staff_id, staff_name, event, user_agent)
  values (v_actor, v_name, p_event, left(nullif(btrim(p_user_agent), ''), 300))
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.record_staff_session_event(text, text) from public, anon;
grant execute on function public.record_staff_session_event(text, text) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216181000', 'staff_login_logout_history') on conflict (version) do nothing;
