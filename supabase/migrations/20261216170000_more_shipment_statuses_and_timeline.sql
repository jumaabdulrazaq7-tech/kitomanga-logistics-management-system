-- More shipment statuses, a quick status change from the timeline, and hold /
-- cancel events in the Status & Audit Timeline.
--
-- The seven main milestones stay exactly as they were (Received, Packed,
-- Dispatched, On Transit, In Customs, Arrived, Delivered). Six optional steps
-- are added between them:
--   CREATED            Shipment Created (before the cargo reaches the warehouse)
--   PROCESSING         Processing
--   READY_FOR_PACKING  Ready for Packing
--   CUSTOMS_CLEARED    Customs Cleared
--   READY_FOR_DELIVERY Ready for Delivery
--   OUT_FOR_DELIVERY   Out for Delivery
-- Any active staff member may move a shipment forward to any status up to and
-- including the next main milestone (so the optional steps can be used or
-- skipped). Going back, or jumping over a main milestone, is still a
-- correction that only an Admin or Manager can make, with a reason — the same
-- rule as before.
--
-- "On Hold" stays a flag (set_shipment_hold) and "Cancelled" stays Void
-- Shipment (Admin only). Both now also write an entry into
-- shipment_status_history (event_type HOLD_APPLIED / HOLD_RELEASED /
-- CANCELLED / RESTORED) so the timeline shows who did it and when.

set lock_timeout = '5s';
set statement_timeout = '60s';

create or replace function public.shipment_status_rank(p_status text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select array_position(array[
    'CREATED', 'RECEIVED', 'PROCESSING', 'READY_FOR_PACKING', 'PACKED',
    'DISPATCHED', 'ON_TRANSIT', 'IN_CUSTOMS', 'CUSTOMS_CLEARED', 'ARRIVED',
    'READY_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED'
  ]::text[], p_status)
$$;

create or replace function public.is_shipment_status_correction(p_current text, p_new text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select not (
    coalesce(public.shipment_status_rank(p_new) > public.shipment_status_rank(p_current), false)
    and not exists (
      select 1
      from unnest(array['RECEIVED', 'PACKED', 'DISPATCHED', 'ON_TRANSIT', 'IN_CUSTOMS', 'ARRIVED', 'DELIVERED']::text[]) as milestone(code)
      where public.shipment_status_rank(milestone.code) > public.shipment_status_rank(p_current)
        and public.shipment_status_rank(milestone.code) < public.shipment_status_rank(p_new)
    )
  )
$$;

grant execute on function public.shipment_status_rank(text) to authenticated, anon;
grant execute on function public.is_shipment_status_correction(text, text) to authenticated;

-- Status values ----------------------------------------------------------------
alter table public.shipments drop constraint if exists shipments_status_check;
alter table public.shipments
  add constraint shipments_status_check
  check (status in (
    'CREATED', 'RECEIVED', 'PROCESSING', 'READY_FOR_PACKING', 'PACKED',
    'DISPATCHED', 'ON_TRANSIT', 'IN_CUSTOMS', 'CUSTOMS_CLEARED', 'ARRIVED',
    'READY_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED'
  ));

alter table public.shipment_status_history drop constraint if exists shipment_status_history_previous_check;
alter table public.shipment_status_history drop constraint if exists shipment_status_history_new_check;
alter table public.shipment_status_history
  add constraint shipment_status_history_previous_check
  check (previous_status is null or previous_status in (
    'CREATED', 'RECEIVED', 'PROCESSING', 'READY_FOR_PACKING', 'PACKED',
    'DISPATCHED', 'ON_TRANSIT', 'IN_CUSTOMS', 'CUSTOMS_CLEARED', 'ARRIVED',
    'READY_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED'
  ));
alter table public.shipment_status_history
  add constraint shipment_status_history_new_check
  check (new_status in (
    'CREATED', 'RECEIVED', 'PROCESSING', 'READY_FOR_PACKING', 'PACKED',
    'DISPATCHED', 'ON_TRANSIT', 'IN_CUSTOMS', 'CUSTOMS_CLEARED', 'ARRIVED',
    'READY_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED'
  ));

alter table public.shipment_status_history
  add column if not exists event_type text not null default 'STATUS';
alter table public.shipment_status_history drop constraint if exists shipment_status_history_event_type_check;
alter table public.shipment_status_history
  add constraint shipment_status_history_event_type_check
  check (event_type in ('STATUS', 'HOLD_APPLIED', 'HOLD_RELEASED', 'CANCELLED', 'RESTORED'));

create or replace function public.shipment_status_label(p_status text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_status
    when 'CREATED' then 'Shipment Created'
    when 'RECEIVED' then 'Received at Dubai Office'
    when 'PROCESSING' then 'Processing'
    when 'READY_FOR_PACKING' then 'Ready for Packing'
    when 'PACKED' then 'Packed for Dispatch'
    when 'DISPATCHED' then 'Dispatched from Dubai'
    when 'ON_TRANSIT' then 'On Transit to Tanzania'
    when 'IN_CUSTOMS' then 'In Customs'
    when 'CUSTOMS_CLEARED' then 'Customs Cleared'
    when 'ARRIVED' then 'Arrived at Tanzania Office'
    when 'READY_FOR_DELIVERY' then 'Ready for Delivery'
    when 'OUT_FOR_DELIVERY' then 'Out for Delivery'
    when 'DELIVERED' then 'Delivered'
    else p_status
  end
$$;

-- Status changes ----------------------------------------------------------------
create or replace function public.transition_shipment_status(
  p_shipment_id text,
  p_new_status text,
  p_location text default null,
  p_public_note text default null,
  p_internal_note text default null,
  p_customs_type text default null,
  p_customs_location text default null,
  p_dispatch_reference text default null,
  p_correction_reason text default null,
  p_recipient_name text default null,
  p_recipient_phone text default null,
  p_delivered_at timestamptz default null,
  p_delivery_notes text default null,
  p_proof_storage_path text default null
)
returns public.shipment_status_history
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_actor_name text;
  v_actor_role text;
  v_shipment public.shipments%rowtype;
  v_is_correction boolean;
  v_changed_at timestamptz := now();
  v_history public.shipment_status_history%rowtype;
begin
  select profile.name, profile.role
  into v_actor_name, v_actor_role
  from public.staff_profiles as profile
  where profile.id = v_actor_id
    and profile.active
    and not profile.must_change_password;

  if v_actor_name is null then
    raise exception 'An active staff session is required.';
  end if;

  if public.shipment_status_rank(p_new_status) is null then
    raise exception 'Unsupported shipment status: %', p_new_status;
  end if;

  select * into v_shipment
  from public.shipments
  where id = p_shipment_id
  for update;

  if v_shipment.id is null then
    raise exception 'Shipment not found.';
  end if;
  if v_shipment.voided_at is not null then
    raise exception 'This shipment is cancelled. An Admin must restore it before its status can change.';
  end if;
  if v_shipment.status = p_new_status then
    raise exception 'Shipment is already in status %.', p_new_status;
  end if;

  -- Forward moves up to and including the next main milestone are normal
  -- steps; the optional steps in between (Processing, Ready for Packing,
  -- Customs Cleared, Ready for Delivery, Out for Delivery) may be used or
  -- skipped. Going back, or jumping over a main milestone, is a correction.
  v_is_correction := public.is_shipment_status_correction(v_shipment.status, p_new_status);

  if v_is_correction then
    if v_actor_role not in ('Admin', 'Manager') then
      raise exception 'Only an Admin or Manager can skip or reverse lifecycle stages.';
    end if;
    if nullif(btrim(p_correction_reason), '') is null then
      raise exception 'Reason for status correction is required.';
    end if;
  end if;

  -- Was: every item's allocated sum >= its quantity (100% boxed). Now: at
  -- least one item has some allocation — partial packing (e.g. 4 of 10
  -- pieces boxed, 6 remain in storage for a later Packing List) is a valid,
  -- normal reason to mark a shipment PACKED; it is a deliberate staff
  -- action, not an automatic 100%-allocation checkpoint.
  if p_new_status = 'PACKED' and not exists (
    select 1
    from public.shipment_items as item
    join public.packing_list_items as allocation on allocation.shipment_item_id = item.id
    where item.shipment_id = p_shipment_id
  ) then
    raise exception 'At least one shipment item must be packed into a Packing List box before marking the shipment PACKED.';
  end if;

  if p_new_status = 'IN_CUSTOMS' then
    if p_customs_type not in ('AIRPORT', 'SEA_PORT') then
      raise exception 'Customs type Airport or Sea Port is required.';
    end if;
  end if;

  if p_new_status = 'DELIVERED' then
    if nullif(btrim(p_recipient_name), '') is null then
      raise exception 'Recipient name is required before delivery.';
    end if;
    if p_delivered_at is null then
      raise exception 'Collection or delivery date is required.';
    end if;
  end if;

  perform set_config('app.status_transition_authorized', 'true', true);
  update public.shipments
  set status = p_new_status,
      customs_type = case when p_new_status = 'IN_CUSTOMS' then p_customs_type else customs_type end,
      customs_location = case when p_new_status = 'IN_CUSTOMS' then nullif(btrim(p_customs_location), '') else customs_location end,
      customs_started_at = case when p_new_status = 'IN_CUSTOMS' then v_changed_at else customs_started_at end,
      dispatch_reference = case when p_new_status = 'DISPATCHED' then nullif(btrim(p_dispatch_reference), '') else dispatch_reference end,
      dispatched_at = case when p_new_status = 'DISPATCHED' then v_changed_at else dispatched_at end,
      arrived_at = case when p_new_status = 'ARRIVED' then v_changed_at else arrived_at end,
      delivered_at = case when p_new_status = 'DELIVERED' then p_delivered_at else delivered_at end,
      updated_at = v_changed_at::text,
      status_history = status_history || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'status', p_new_status,
        'location', nullif(btrim(p_location), ''),
        'timestamp', v_changed_at,
        'staff', v_actor_name,
        'note', nullif(btrim(p_public_note), ''),
        'isPublic', true,
        'customsType', p_customs_type,
        'customsLocation', nullif(btrim(p_customs_location), '')
      )))
  where id = p_shipment_id;

  insert into public.shipment_status_history (
    shipment_id, previous_status, new_status, location, customs_type,
    customs_location, dispatch_reference, public_note, internal_note,
    is_correction, correction_reason, changed_by, changed_by_name, changed_at
  ) values (
    p_shipment_id, v_shipment.status, p_new_status, nullif(btrim(p_location), ''),
    case when p_new_status = 'IN_CUSTOMS' then p_customs_type else null end,
    case when p_new_status = 'IN_CUSTOMS' then nullif(btrim(p_customs_location), '') else null end,
    case when p_new_status = 'DISPATCHED' then nullif(btrim(p_dispatch_reference), '') else null end,
    nullif(btrim(p_public_note), ''), nullif(btrim(p_internal_note), ''),
    v_is_correction, nullif(btrim(p_correction_reason), ''),
    v_actor_id, v_actor_name, v_changed_at
  ) returning * into v_history;

  if p_new_status = 'DELIVERED' then
    insert into public.shipment_delivery_confirmations (
      shipment_id, recipient_name, recipient_phone, delivered_at,
      released_by, notes, proof_storage_path
    ) values (
      p_shipment_id, btrim(p_recipient_name), nullif(btrim(p_recipient_phone), ''),
      p_delivered_at, v_actor_id, nullif(btrim(p_delivery_notes), ''),
      nullif(btrim(p_proof_storage_path), '')
    )
    on conflict (shipment_id) do update set
      recipient_name = excluded.recipient_name,
      recipient_phone = excluded.recipient_phone,
      delivered_at = excluded.delivered_at,
      released_by = excluded.released_by,
      notes = excluded.notes,
      proof_storage_path = excluded.proof_storage_path;
  end if;

  insert into public.business_audit_log (
    action, entity_type, entity_id, actor_id, actor_name, occurred_at, details
  ) values (
    case when p_new_status = 'DELIVERED' then 'DELIVERED_CONFIRMED' else 'STATUS_UPDATED' end,
    'shipment', p_shipment_id, v_actor_id, v_actor_name, v_changed_at,
    jsonb_strip_nulls(jsonb_build_object(
      'previous_status', v_shipment.status,
      'new_status', p_new_status,
      'is_correction', v_is_correction,
      'correction_reason', nullif(btrim(p_correction_reason), '')
    ))
  );

  return v_history;
end;
$$;

revoke all on function public.transition_shipment_status(
  text, text, text, text, text, text, text, text, text,
  text, text, timestamptz, text, text
) from public, anon;
grant execute on function public.transition_shipment_status(
  text, text, text, text, text, text, text, text, text,
  text, text, timestamptz, text, text
) to authenticated;

-- Hold and cancel events in the timeline ------------------------------------
create or replace function public.log_shipment_flag_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
begin
  select profile.name into v_actor_name from public.staff_profiles as profile where profile.id = v_actor;

  if new.is_on_hold is distinct from old.is_on_hold then
    insert into public.shipment_status_history (
      shipment_id, previous_status, new_status, event_type, internal_note,
      changed_by, changed_by_name, changed_at, metadata
    ) values (
      new.id, old.status, new.status,
      case when new.is_on_hold then 'HOLD_APPLIED' else 'HOLD_RELEASED' end,
      case when new.is_on_hold then nullif(btrim(new.hold_reason), '') else nullif(btrim(old.hold_reason), '') end,
      v_actor, coalesce(v_actor_name, 'System'), now(),
      jsonb_build_object('source', 'set_shipment_hold')
    );
  end if;

  if new.voided_at is distinct from old.voided_at then
    insert into public.shipment_status_history (
      shipment_id, previous_status, new_status, event_type, internal_note,
      changed_by, changed_by_name, changed_at, metadata
    ) values (
      new.id, old.status, new.status,
      case when new.voided_at is not null then 'CANCELLED' else 'RESTORED' end,
      case when new.voided_at is not null then nullif(btrim(new.voided_reason), '') else null end,
      v_actor, coalesce(v_actor_name, 'System'), now(),
      jsonb_build_object('source', 'void_shipment')
    );
  end if;
  return new;
end;
$$;

revoke all on function public.log_shipment_flag_events() from public, anon, authenticated;
drop trigger if exists trg_log_shipment_flag_events on public.shipments;
create trigger trg_log_shipment_flag_events
  after update of is_on_hold, voided_at on public.shipments
  for each row execute function public.log_shipment_flag_events();

-- Storage by location: the new statuses fall in the right place -------------
create or replace function public.inventory_item_locations()
returns table (
  shipment_item_id uuid, item_code text, description text, unit text,
  total_quantity numeric, packed_quantity numeric, dispatched_quantity numeric,
  returned_quantity numeric, storage_quantity numeric,
  dubai_quantity numeric, in_transit_quantity numeric, dar_quantity numeric,
  shipment_id text, tracking_number text, shipment_status text,
  customer_id text, customer_name text, last_updated timestamptz
)
language sql
security definer
stable
set search_path = ''
as $$
  with packed as (
    select
      allocation.shipment_item_id as item_id,
      sum(allocation.quantity) filter (where list.status in ('Draft','Closed','Dispatched')) as packed_quantity,
      sum(allocation.quantity) filter (where list.status = 'Dispatched') as dispatched_quantity
    from public.packing_list_items as allocation
    join public.packing_lists as list on list.id = allocation.packing_list_id
    group by allocation.shipment_item_id
  ),
  returned as (
    select ret.shipment_item_id as item_id, sum(ret.quantity) as returned_quantity
    from public.item_returns as ret
    group by ret.shipment_item_id
  ),
  base as (
    select
      item.id as shipment_item_id, item.item_code, item.description, item.unit,
      item.quantity as total_quantity,
      coalesce(packed.packed_quantity, 0) as packed_quantity,
      coalesce(packed.dispatched_quantity, 0) as dispatched_quantity,
      coalesce(returned.returned_quantity, 0) as returned_quantity,
      greatest(0, item.quantity - coalesce(packed.dispatched_quantity, 0) - coalesce(returned.returned_quantity, 0)) as storage_quantity,
      greatest(0, item.quantity - coalesce(returned.returned_quantity, 0)) as remaining_quantity,
      shipment.id as shipment_id, shipment.tracking_number, shipment.status as shipment_status,
      nullif(shipment.updated_at, '')::timestamptz as last_updated,
      customer.id as customer_id,
      coalesce(nullif(customer.company, ''), nullif(customer.name, ''), nullif(shipment.customer_name_snapshot, ''), 'Unknown') as customer_name
    from public.shipment_items as item
    join public.shipments as shipment on shipment.id = item.shipment_id
    left join public.customers as customer on customer.id = shipment.customer_id
    left join packed on packed.item_id = item.id
    left join returned on returned.item_id = item.id
    where shipment.voided_at is null
  ),
  located as (
    select base.*,
      case
        when base.dispatched_quantity > 0 then least(base.dispatched_quantity, base.remaining_quantity)
        when public.shipment_status_rank(base.shipment_status) < public.shipment_status_rank('DISPATCHED') then 0
        else base.remaining_quantity
      end as moved_quantity
    from base
  )
  select
    located.shipment_item_id, located.item_code, located.description, located.unit,
    located.total_quantity, located.packed_quantity, located.dispatched_quantity,
    located.returned_quantity, located.storage_quantity,
    located.remaining_quantity - located.moved_quantity as dubai_quantity,
    case when public.shipment_status_rank(located.shipment_status) < public.shipment_status_rank('ARRIVED')
      then located.moved_quantity else 0 end as in_transit_quantity,
    case when located.shipment_status <> 'DELIVERED'
      and public.shipment_status_rank(located.shipment_status) >= public.shipment_status_rank('ARRIVED') then located.moved_quantity else 0 end as dar_quantity,
    located.shipment_id, located.tracking_number, located.shipment_status,
    located.customer_id, located.customer_name, located.last_updated
  from located;
$$;
revoke all on function public.inventory_item_locations() from public, anon, authenticated;

-- Public tracking: only real status changes, never hold/cancel notes --------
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
        and history.event_type = 'STATUS'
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
        and history.event_type = 'STATUS'
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.track_shipment(text) from public;
grant execute on function public.track_shipment(text) to anon, authenticated;

-- The website keeps its seven-step timeline; an optional step counts as the
-- main milestone it follows.
create or replace function public.get_public_shipment_tracking(lookup_tracking_number text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_number text := upper(btrim(coalesce(lookup_tracking_number, '')));
  v_shipment public.shipments%rowtype;
  v_steps text[] := array['RECEIVED', 'PACKED', 'DISPATCHED', 'ON_TRANSIT', 'IN_CUSTOMS', 'ARRIVED', 'DELIVERED'];
  v_current int;
begin
  if length(v_number) < 5 or length(v_number) > 40 or v_number !~ '^[A-Z0-9_-]+$' then
    return null;
  end if;

  select * into v_shipment
  from public.shipments
  where upper(tracking_number) = v_number
    and voided_at is null;
  if not found then return null; end if;

  select count(*) into v_current
  from unnest(v_steps) as step(code)
  where public.shipment_status_rank(step.code) <= public.shipment_status_rank(v_shipment.status);

  return jsonb_build_object(
    'tracking_number', v_shipment.tracking_number,
    'current_status', case when v_shipment.is_on_hold then 'On Hold'
                           else public.shipment_status_label(v_shipment.status) end,
    'origin', v_shipment.origin,
    'destination', concat_ws(', ', nullif(v_shipment.destination_city, ''), nullif(v_shipment.destination, '')),
    'shipment_method', v_shipment.shipment_type,
    'date_received', coalesce(
      (select min(history.changed_at) from public.shipment_status_history as history
       where history.shipment_id = v_shipment.id and history.event_type = 'STATUS'
         and history.new_status = 'RECEIVED')::text,
      v_shipment.created_at),
    'estimated_date', null,
    'latest_update', coalesce(
      (select max(history.changed_at) from public.shipment_status_history as history
       where history.shipment_id = v_shipment.id and history.event_type = 'STATUS')::text,
      v_shipment.updated_at),
    'timeline', (
      select jsonb_agg(jsonb_build_object(
        'status', public.shipment_status_label(step.code),
        'date', case when step.position <= v_current then (
          select max(history.changed_at) from public.shipment_status_history as history
          where history.shipment_id = v_shipment.id and history.event_type = 'STATUS'
            and history.new_status = step.code)::text end,
        'completed', step.position <= v_current
      ) order by step.position)
      from unnest(v_steps) with ordinality as step(code, position)
    )
  );
end;
$$;

revoke all on function public.get_public_shipment_tracking(text) from public;
grant execute on function public.get_public_shipment_tracking(text) to anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216170000', 'more_shipment_statuses_and_timeline')
on conflict (version) do nothing;
