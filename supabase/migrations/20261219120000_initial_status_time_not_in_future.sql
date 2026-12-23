-- The first status event of a new shipment is never dated in the future.
--
-- create_shipment stores the shipment date as a bare 'YYYY-MM-DD' in the
-- company time zone (20261218100000_backdated_shipment_dates.sql). The trigger
-- that writes the first shipment_status_history row cast that text straight to
-- timestamptz, i.e. midnight in the database session zone (UTC). Between
-- midnight and 04:00 in Dubai that is a time later than now(), so the
-- "Received" event sorted after every later status change on the timeline.
--
-- Now:
-- * a full timestamp in created_at is used as before;
-- * a bare date equal to today (company time zone) uses now(), the real time
--   the shipment was entered;
-- * a bare earlier date (backdated cargo) is midnight of that day in the
--   company time zone;
-- * the result is never later than now().
-- Existing rows are not changed.

set lock_timeout = '5s';
set statement_timeout = '120s';

create or replace function public.create_initial_shipment_status_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value text := nullif(btrim(new.created_at), '');
  v_zone text;
  v_at timestamptz;
begin
  if v_value is null then
    v_at := now();
  elsif v_value ~ '^\d{4}-\d{2}-\d{2}$' then
    if v_value = public.business_today() then
      v_at := now();
    else
      select coalesce(nullif(btrim(document_number_timezone), ''), 'Asia/Dubai') into v_zone
      from public.company_settings where id = 'default';
      begin
        v_at := (v_value::date)::timestamp at time zone coalesce(v_zone, 'Asia/Dubai');
      exception when others then
        v_at := (v_value::date)::timestamp at time zone 'Asia/Dubai';
      end;
    end if;
  else
    v_at := v_value::timestamptz;
  end if;

  insert into public.shipment_status_history (
    shipment_id, previous_status, new_status, location, public_note,
    changed_by, changed_by_name, changed_at, metadata
  ) values (
    new.id, null, new.status, new.origin, 'Cargo received at the Dubai office.',
    (select auth.uid()), coalesce(nullif(new.created_by, ''), 'System'),
    least(v_at, now()),
    jsonb_build_object('source', 'shipment_created')
  );
  return new;
end;
$$;

revoke all on function public.create_initial_shipment_status_history() from public, anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261219120000', 'initial_status_time_not_in_future') on conflict (version) do nothing;
