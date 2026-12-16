-- Security hardening from the 2026-12-16 security review.
--
-- 1. New Supabase Auth users start INACTIVE. staff-admin writes the real
--    `active` value itself, so only accounts an Admin creates can sign in;
--    a self sign-up (if Auth sign-ups were ever left on) gets no data access.
-- 2. Direct API writes to `shipments` (PostgREST as the `authenticated`
--    role) can no longer create shipments or change money, void, hold,
--    delivery-timeline or identity fields. Those go through the SECURITY
--    DEFINER RPCs, which check the caller's role and write the audit log.
-- 3. Public tracking (`track_shipment`, anon) no longer returns the customer's
--    full name, never shows voided shipments and rejects malformed numbers.
-- 4. `payment_refunds` gets the same active-staff gate as the other tables.
-- 5. The `anon` role loses all table privileges (it only ever needs the two
--    public tracking RPCs), and nobody gets TRUNCATE/TRIGGER/REFERENCES.
-- 6. Login attempt throttling and session revocation helpers for the
--    staff-login / staff-admin / complete-password-change Edge Functions
--    (service_role only).

-- 1 -------------------------------------------------------------------------
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_username text;
  fallback_username text;
  resolved_username text;
begin
  requested_username := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  fallback_username := regexp_replace(lower(split_part(new.email, '@', 1)), '[^a-z0-9._-]', '', 'g');

  if requested_username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'
    and not exists (
      select 1 from public.staff_profiles profile
      where lower(profile.username) = requested_username
    ) then
    resolved_username := requested_username;
  else
    if fallback_username !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
      fallback_username := 'staff-' || left(new.id::text, 8);
    end if;

    fallback_username := left(fallback_username, 32);
    if exists (
      select 1 from public.staff_profiles profile
      where lower(profile.username) = fallback_username
    ) then
      fallback_username := left(fallback_username, 23) || '-' || left(new.id::text, 8);
    end if;
    resolved_username := fallback_username;
  end if;

  -- Inactive until an Admin enables the account (staff-admin sets it).
  insert into public.staff_profiles (id, email, username, name, initials, role, active, disabled_at)
  values (
    new.id,
    new.email,
    resolved_username,
    coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
    coalesce(new.raw_user_meta_data ->> 'initials', upper(left(split_part(new.email, '@', 1), 2))),
    'Operations Staff',
    false,
    now()
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
revoke all on function public.staff_profiles_guard_self_update() from public, anon, authenticated;

-- 2 -------------------------------------------------------------------------
-- SECURITY DEFINER RPCs run as the function owner, so `current_user` is only
-- `authenticated`/`anon` for writes that come straight from the REST API.
create or replace function public.guard_shipment_direct_api_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Shipments must be created through Create Shipment.';
  end if;

  if new.amount_paid is distinct from old.amount_paid then
    raise exception 'Amount paid comes from recorded payments and cannot be edited directly.';
  end if;
  if new.voided_at is distinct from old.voided_at
    or new.voided_by is distinct from old.voided_by
    or new.voided_reason is distinct from old.voided_reason then
    raise exception 'Use Void Shipment (Admin) to void or restore a shipment.';
  end if;
  if new.is_on_hold is distinct from old.is_on_hold
    or new.hold_reason is distinct from old.hold_reason
    or new.held_at is distinct from old.held_at
    or new.held_by is distinct from old.held_by then
    raise exception 'Use Put on Hold / Release Hold to change the hold status.';
  end if;
  if new.dispatched_at is distinct from old.dispatched_at
    or new.arrived_at is distinct from old.arrived_at
    or new.delivered_at is distinct from old.delivered_at
    or new.customs_started_at is distinct from old.customs_started_at
    or new.customs_type is distinct from old.customs_type
    or new.customs_location is distinct from old.customs_location
    or new.dispatch_reference is distinct from old.dispatch_reference then
    raise exception 'Shipment timeline fields change only through a status update.';
  end if;
  if new.id is distinct from old.id
    or new.tracking_number is distinct from old.tracking_number
    or new.invoice_number is distinct from old.invoice_number
    or new.accounting_journal_entry_id is distinct from old.accounting_journal_entry_id
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at then
    raise exception 'Shipment numbers, accounting links and creator are immutable.';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_shipment_direct_api_write() from public, anon, authenticated;

drop trigger if exists trg_guard_shipment_direct_api_write on public.shipments;
create trigger trg_guard_shipment_direct_api_write
  before insert or update on public.shipments
  for each row execute function public.guard_shipment_direct_api_write();

-- 3 -------------------------------------------------------------------------
create or replace function public.mask_person_name(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    nullif(
      array_to_string(array(
        select left(part, 1) || '***'
        from regexp_split_to_table(btrim(coalesce(p_name, '')), '\s+') as part
        where part <> ''
        limit 3
      ), ' '),
      ''),
    '—');
$$;

create or replace function public.track_shipment(p_tracking_number text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_number text := upper(btrim(coalesce(p_tracking_number, '')));
  v_shipment public.shipments%rowtype;
  v_receiver_name text;
begin
  if length(v_number) < 5 or length(v_number) > 40 or v_number !~ '^[A-Z0-9_-]+$' then
    return null;
  end if;

  select * into v_shipment
  from public.shipments
  where upper(tracking_number) = v_number
    and voided_at is null;
  if not found then return null; end if;

  select name into v_receiver_name
  from public.customers
  where id = v_shipment.customer_id;

  return jsonb_build_object(
    'shipmentNumber', v_shipment.tracking_number,
    'status', v_shipment.status,
    'statusLabel', public.shipment_status_label(v_shipment.status),
    'isOnHold', v_shipment.is_on_hold,
    'origin', v_shipment.origin,
    'destination', v_shipment.destination_city || ', ' || v_shipment.destination,
    'currentLocation', coalesce((
      select history.location
      from public.shipment_status_history as history
      where history.shipment_id = v_shipment.id
        and history.location is not null
      order by history.changed_at desc, history.id desc
      limit 1
    ), v_shipment.destination_city),
    -- Initials only: tracking numbers are sequential, so a full name here
    -- would let anyone list every customer.
    'receiver', public.mask_person_name(coalesce(v_receiver_name, v_shipment.customer_name_snapshot)),
    'weightKg', v_shipment.weight_kg,
    'pcs', v_shipment.pcs,
    'lastUpdate', v_shipment.updated_at,
    'history', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'status', history.new_status,
        'label', public.shipment_status_label(history.new_status),
        'location', history.location,
        'customsType', history.customs_type,
        'customsLocation', history.customs_location,
        'time', history.changed_at,
        'description', history.public_note
      )) order by history.changed_at, history.id)
      from public.shipment_status_history as history
      where history.shipment_id = v_shipment.id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.track_shipment(text) from public;
grant execute on function public.track_shipment(text) to anon, authenticated;
revoke all on function public.mask_person_name(text) from public, anon, authenticated;

-- 4 -------------------------------------------------------------------------
drop policy if exists "active staff access gate" on public.payment_refunds;
create policy "active staff access gate" on public.payment_refunds
  as restrictive for all to authenticated
  using ((select public.is_active_staff()))
  with check ((select public.is_active_staff()));

-- 5 -------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke truncate, trigger, references on all tables in schema public from authenticated;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke truncate, trigger, references on tables from authenticated;

-- 6 -------------------------------------------------------------------------
create table if not exists public.staff_login_attempts (
  identifier text primary key,
  failed_count integer not null default 0,
  first_failed_at timestamptz,
  locked_until timestamptz,
  reset_count integer not null default 0,
  reset_window_start timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.staff_login_attempts enable row level security;
revoke all on public.staff_login_attempts from public, anon, authenticated;

-- Returns seconds until the identifier may try again (0 = allowed).
create or replace function public.staff_login_locked_seconds(p_identifier text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select greatest(0, ceil(extract(epoch from (locked_until - now()))))::integer
    from public.staff_login_attempts
    where identifier = lower(btrim(p_identifier)) and locked_until > now()
  ), 0);
$$;

-- 5 failed passwords within 15 minutes lock the identifier for 15 minutes.
create or replace function public.staff_login_record(p_identifier text, p_success boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text := left(lower(btrim(coalesce(p_identifier, ''))), 254);
begin
  if v_id = '' then return; end if;
  if p_success then
    update public.staff_login_attempts
    set failed_count = 0, first_failed_at = null, locked_until = null, updated_at = now()
    where identifier = v_id;
    return;
  end if;

  insert into public.staff_login_attempts as a (identifier, failed_count, first_failed_at)
  values (v_id, 1, now())
  on conflict (identifier) do update set
    failed_count = case when a.first_failed_at is null or a.first_failed_at < now() - interval '15 minutes'
                        then 1 else a.failed_count + 1 end,
    first_failed_at = case when a.first_failed_at is null or a.first_failed_at < now() - interval '15 minutes'
                           then now() else a.first_failed_at end,
    updated_at = now();

  update public.staff_login_attempts
  set locked_until = now() + interval '15 minutes', failed_count = 0, first_failed_at = null
  where identifier = v_id and failed_count >= 5;
end;
$$;

-- At most 3 password-reset emails per identifier per hour.
create or replace function public.staff_reset_request_allowed(p_identifier text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text := left(lower(btrim(coalesce(p_identifier, ''))), 254);
  v_count integer;
begin
  if v_id = '' then return false; end if;
  insert into public.staff_login_attempts as a (identifier, reset_count, reset_window_start)
  values (v_id, 1, now())
  on conflict (identifier) do update set
    reset_count = case when a.reset_window_start is null or a.reset_window_start < now() - interval '1 hour'
                       then 1 else a.reset_count + 1 end,
    reset_window_start = case when a.reset_window_start is null or a.reset_window_start < now() - interval '1 hour'
                              then now() else a.reset_window_start end,
    updated_at = now()
  returning reset_count into v_count;
  return v_count <= 3;
end;
$$;

-- Signs a user out everywhere (optionally keeping one session), so a stolen
-- session stops working after a password reset or account disable.
create or replace function public.revoke_staff_sessions(p_user uuid, p_keep_session uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from auth.sessions
  where user_id = p_user and (p_keep_session is null or id <> p_keep_session);
  delete from auth.refresh_tokens
  where user_id = p_user::text and session_id is null;
end;
$$;

revoke all on function public.staff_login_locked_seconds(text) from public, anon, authenticated;
revoke all on function public.staff_login_record(text, boolean) from public, anon, authenticated;
revoke all on function public.staff_reset_request_allowed(text) from public, anon, authenticated;
revoke all on function public.revoke_staff_sessions(uuid, uuid) from public, anon, authenticated;
grant all on public.staff_login_attempts to service_role;
grant execute on function public.staff_login_locked_seconds(text) to service_role;
grant execute on function public.staff_login_record(text, boolean) to service_role;
grant execute on function public.staff_reset_request_allowed(text) to service_role;
grant execute on function public.revoke_staff_sessions(uuid, uuid) to service_role;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216120000', 'security_hardening') on conflict (version) do nothing;
