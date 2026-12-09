-- 1. Per-piece pricing: some cargo (e.g. phones) is charged per item rather
--    than by weight or CBM. Each cargo item now has a charge basis:
--      MEASUREMENT  covered by the shipment's weight/CBM x rate (as before)
--      PER_ITEM     quantity x unit_price_usd, added on top of the freight
--    shipments.per_item_amount_usd keeps the per-piece total, so
--    base_amount_usd = weight/CBM x rate + per_item_amount_usd.
-- 2. Storage by location: search_inventory() reports how much of each item is
--    in the Dubai warehouse, in transit, or at the Dar es Salaam office, and
--    can filter by location. inventory_location_summary() gives the totals.
-- Additive: existing items default to MEASUREMENT and existing totals are unchanged.

set lock_timeout = '5s';
set statement_timeout = '120s';

alter table public.shipment_items
  add column if not exists charge_basis text not null default 'MEASUREMENT',
  add column if not exists unit_price_usd numeric(14,6);

-- Adding columns does not fire row triggers; the constraint is checked on
-- existing rows, which are all MEASUREMENT with no price.
alter table public.shipment_items drop constraint if exists shipment_items_charge_basis_check;
alter table public.shipment_items add constraint shipment_items_charge_basis_check check (
  (charge_basis = 'MEASUREMENT' and unit_price_usd is null) or
  (charge_basis = 'PER_ITEM' and unit_price_usd is not null and unit_price_usd > 0)
);

alter table public.shipment_items
  add column if not exists line_amount_usd numeric(16,2) generated always as (
    case when charge_basis = 'PER_ITEM' then round(quantity * unit_price_usd, 2) end
  ) stored;

alter table public.shipments
  add column if not exists per_item_amount_usd numeric(16,2) not null default 0;
alter table public.shipments drop constraint if exists shipments_per_item_amount_usd_check;
alter table public.shipments add constraint shipments_per_item_amount_usd_check check (per_item_amount_usd >= 0);

-- The per-piece total is part of the finalized invoice snapshot.
create or replace function public.guard_invoice_correction_fields()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if old.invoice_finalized_at is not null
    and coalesce(current_setting('app.invoice_amend_authorized', true), 'false') <> 'true'
    and (
      new.currency is distinct from old.currency or
      new.base_rate is distinct from old.base_rate or
      new.shipping_rate is distinct from old.shipping_rate or
      new.other_charges is distinct from old.other_charges or
      new.discount is distinct from old.discount or
      new.discount_reason is distinct from old.discount_reason or
      new.total_amount is distinct from old.total_amount or
      new.per_item_amount_usd is distinct from old.per_item_amount_usd or
      new.invoice_revision is distinct from old.invoice_revision or
      new.invoice_amended_at is distinct from old.invoice_amended_at or
      new.invoice_amended_by is distinct from old.invoice_amended_by or
      new.invoice_amendment_reason is distinct from old.invoice_amendment_reason
    ) then
    raise exception 'Use Edit Shipment to correct a finalized invoice with a reason.';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_invoice_correction_fields() from public, anon, authenticated;

-- On a finalized invoice only the description and, for per-piece items, the
-- price per piece can change, and only inside the correction RPC.
create or replace function public.guard_finalized_shipment_items()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare v_shipment_id text; v_allocated numeric(14,3) := 0;
begin
  v_shipment_id := case when tg_op = 'DELETE' then old.shipment_id else new.shipment_id end;
  if exists (select 1 from public.shipments where id = v_shipment_id and invoice_finalized_at is not null) then
    if tg_op = 'UPDATE'
      and coalesce(current_setting('app.shipment_correction_authorized', true), 'false') = 'true'
      and (to_jsonb(new) - 'description' - 'unit_price_usd' - 'line_amount_usd' - 'updated_at')
        = (to_jsonb(old) - 'description' - 'unit_price_usd' - 'line_amount_usd' - 'updated_at') then
      return new;
    end if;
    raise exception 'Cargo items on a finalized invoice are immutable.';
  end if;
  if tg_op = 'DELETE' and exists (select 1 from public.packing_list_items where shipment_item_id = old.id) then
    raise exception 'This item is already used in a Packing List and cannot be deleted.';
  end if;
  if tg_op = 'UPDATE' and new.quantity <> old.quantity then
    select coalesce(sum(allocation.quantity), 0) into v_allocated
    from public.packing_list_items allocation join public.packing_lists list on list.id = allocation.packing_list_id
    where allocation.shipment_item_id = old.id and list.status in ('Draft','Closed','Dispatched');
    if new.quantity < v_allocated then raise exception 'Quantity cannot be reduced below the quantity already allocated to Packing Lists.'; end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function public.guard_finalized_shipment_items() from public, anon, authenticated;

create or replace function public.create_shipment(
  p_request_id uuid,
  p_shipment jsonb,
  p_items jsonb,
  p_finalize_invoice boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_actor_email text;
  v_payload jsonb;
  v_existing public.shipment_create_requests%rowtype;
  v_numbers record;
  v_id text;
  v_now timestamptz := now();
  v_today text := to_char(now() at time zone 'utc', 'YYYY-MM-DD');
  v_created_by text;
  v_item jsonb;
  v_index integer := 0;
  v_entry public.journal_entries%rowtype;
  v_result jsonb;
  v_basis text;
  v_unit_price numeric;
  v_per_item numeric(18,2) := 0;
  v_measurement numeric;
  v_freight_usd numeric(18,2);
begin
  select profile.name, profile.email into v_actor_name, v_actor_email
  from public.staff_profiles as profile
  where profile.id = v_actor and profile.active and not profile.must_change_password;
  if v_actor_name is null then
    raise exception 'An active staff session is required to create a shipment.';
  end if;
  if p_request_id is null then
    raise exception 'A request ID is required to create a shipment.';
  end if;
  if jsonb_typeof(p_shipment) is distinct from 'object' then
    raise exception 'Shipment details are required.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one cargo item.';
  end if;
  -- Items charged per piece (e.g. phones) add quantity x price per piece to
  -- the weight/CBM freight.
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_basis := coalesce(nullif(v_item ->> 'chargeBasis', ''), 'MEASUREMENT');
    if v_basis not in ('MEASUREMENT', 'PER_ITEM') then
      raise exception 'Unsupported item charge basis.';
    end if;
    if v_basis = 'PER_ITEM' then
      v_unit_price := nullif(v_item ->> 'unitPriceUsd', '')::numeric;
      if v_unit_price is null or v_unit_price <= 0 or v_unit_price::text in ('NaN', 'Infinity') then
        raise exception 'Every item charged per piece needs a price per piece greater than zero.';
      end if;
      v_per_item := v_per_item + round(coalesce((v_item ->> 'quantity')::numeric, 0) * round(v_unit_price, 6), 2);
    end if;
  end loop;
  v_measurement := case when p_shipment ->> 'shipmentType' = 'Sea Cargo'
    then coalesce((p_shipment ->> 'volumeCbm')::numeric, 0) else coalesce((p_shipment ->> 'weightKg')::numeric, 0) end;
  if v_measurement < 0 then raise exception 'Weight/CBM cannot be negative.'; end if;
  v_freight_usd := round(v_measurement * coalesce((p_shipment ->> 'appliedRateUsd')::numeric, 0), 2);

  v_payload := jsonb_build_object('shipment', p_shipment, 'items', p_items, 'finalize', coalesce(p_finalize_invoice, true));

  -- Two clicks / a retry with the same request ID wait here for each other.
  perform pg_advisory_xact_lock(hashtextextended('create_shipment:' || p_request_id::text, 0));
  select * into v_existing from public.shipment_create_requests where request_id = p_request_id;
  if v_existing.request_id is not null then
    if v_existing.request_payload <> v_payload then
      raise exception 'This request was already used to create shipment %. Refresh before creating another shipment.', v_existing.tracking_number;
    end if;
    if v_existing.shipment_id is null then
      raise exception 'Shipment % from this request was later deleted.', v_existing.tracking_number;
    end if;
    select to_jsonb(shipment) || jsonb_build_object(
      'shipment_items', (select coalesce(jsonb_agg(to_jsonb(item) order by item.sort_order), '[]'::jsonb)
        from public.shipment_items as item where item.shipment_id = shipment.id),
      'shipment_status_history', (select coalesce(jsonb_agg(to_jsonb(event) order by event.changed_at), '[]'::jsonb)
        from public.shipment_status_history as event where event.shipment_id = shipment.id)
    ) into v_result
    from public.shipments as shipment where shipment.id = v_existing.shipment_id;
    return jsonb_build_object('requestId', p_request_id, 'replayed', true, 'shipment', v_result);
  end if;

  select * into v_numbers from public.allocate_shipment_numbers();
  v_id := (floor(extract(epoch from clock_timestamp()) * 1000))::bigint::text
    || '-' || substr(md5(gen_random_uuid()::text), 1, 7);
  v_created_by := coalesce(nullif(btrim(p_shipment ->> 'createdBy'), ''), v_actor_email, v_actor_name);

  insert into public.shipments (
    id, tracking_number, status, shipment_type, cargo_category, service_type,
    customer_id, origin, destination, destination_city, description,
    weight_kg, volume_cbm, pcs, shipping_rate, base_rate, other_charges, discount,
    total_amount, amount_paid, currency,
    customer_name_snapshot, customer_phone_snapshot, customer_email_snapshot,
    pricing_unit, standard_rate_usd, applied_rate_usd, rate_overridden, override_reason,
    overridden_by, override_timestamp, base_currency, base_amount_usd,
    usd_to_tzs_rate_used, usd_to_aed_rate_used, selected_exchange_rate, exchange_rate_date,
    invoice_currency, invoice_amount, invoice_number, invoice_finalized_at,
    packing_list_id, is_on_hold, notes, status_history, created_by, created_at, updated_at,
    per_item_amount_usd
  ) values (
    v_id, v_numbers.tracking_number,
    coalesce(nullif(p_shipment ->> 'status', ''), 'RECEIVED'),
    p_shipment ->> 'shipmentType',
    coalesce(nullif(p_shipment ->> 'cargoCategory', ''), 'General Cargo'),
    coalesce(nullif(p_shipment ->> 'serviceType', ''), p_shipment ->> 'shipmentType'),
    nullif(p_shipment ->> 'customerId', ''),
    p_shipment ->> 'origin', p_shipment ->> 'destination', p_shipment ->> 'destinationCity',
    coalesce(p_shipment ->> 'description', ''),
    coalesce((p_shipment ->> 'weightKg')::numeric, 0),
    coalesce((p_shipment ->> 'volumeCbm')::numeric, 0),
    coalesce((p_shipment ->> 'pcs')::integer, 0),
    coalesce(p_shipment ->> 'shippingRate', ''),
    coalesce((p_shipment ->> 'baseRate')::numeric, 0),
    coalesce((p_shipment ->> 'otherCharges')::numeric, 0),
    coalesce((p_shipment ->> 'discount')::numeric, 0),
    coalesce((p_shipment ->> 'totalAmount')::numeric, 0),
    0,
    p_shipment ->> 'currency',
    nullif(p_shipment ->> 'customerNameSnapshot', ''),
    nullif(p_shipment ->> 'customerPhoneSnapshot', ''),
    nullif(p_shipment ->> 'customerEmailSnapshot', ''),
    nullif(p_shipment ->> 'pricingUnit', ''),
    (p_shipment ->> 'standardRateUsd')::numeric,
    (p_shipment ->> 'appliedRateUsd')::numeric,
    coalesce((p_shipment ->> 'rateOverridden')::boolean, false),
    nullif(btrim(p_shipment ->> 'overrideReason'), ''),
    case when coalesce((p_shipment ->> 'rateOverridden')::boolean, false) then v_actor end,
    case when coalesce((p_shipment ->> 'rateOverridden')::boolean, false) then v_now end,
    'USD',
    (p_shipment ->> 'baseAmountUsd')::numeric,
    (p_shipment ->> 'usdToTzsRateUsed')::numeric,
    (p_shipment ->> 'usdToAedRateUsed')::numeric,
    (p_shipment ->> 'selectedExchangeRate')::numeric,
    nullif(p_shipment ->> 'exchangeRateDate', '')::date,
    nullif(p_shipment ->> 'invoiceCurrency', ''),
    (p_shipment ->> 'invoiceAmount')::numeric,
    v_numbers.invoice_number,
    null,
    nullif(p_shipment ->> 'packingListId', ''),
    coalesce((p_shipment ->> 'isOnHold')::boolean, false),
    nullif(p_shipment ->> 'notes', ''),
    jsonb_build_array(jsonb_build_object(
      'status', coalesce(nullif(p_shipment ->> 'status', ''), 'RECEIVED'),
      'location', p_shipment ->> 'origin',
      'timestamp', to_char(v_now at time zone 'Asia/Dubai', 'YYYY-MM-DD HH24:MI'),
      'staff', v_created_by,
      'note', 'Shipment created.',
      'isPublic', true
    )),
    v_created_by, v_today, v_today,
    v_per_item
  );
  -- With per-piece items the USD total is checked here, after the insert so the
  -- rate-override guard reports first. Totals without them are unchanged.
  if v_per_item > 0 and abs(coalesce((p_shipment ->> 'baseAmountUsd')::numeric, 0) - (v_freight_usd + v_per_item)) > 0.01 then
    raise exception 'The shipment total does not match weight/CBM and per-item prices. Refresh and try again.';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_index := v_index + 1;
    if nullif(btrim(v_item ->> 'description'), '') is null or coalesce((v_item ->> 'quantity')::numeric, 0) <= 0 then
      raise exception 'Every cargo item needs a description and quantity greater than zero.';
    end if;
    v_basis := coalesce(nullif(v_item ->> 'chargeBasis', ''), 'MEASUREMENT');
    insert into public.shipment_items (shipment_id, item_number, description, quantity, unit, sort_order,
      charge_basis, unit_price_usd)
    values (
      v_id,
      coalesce((v_item ->> 'itemNumber')::integer, v_index),
      btrim(v_item ->> 'description'),
      (v_item ->> 'quantity')::numeric,
      coalesce(nullif(v_item ->> 'unit', ''), 'PCS'),
      coalesce((v_item ->> 'sortOrder')::integer, v_index - 1),
      v_basis,
      case when v_basis = 'PER_ITEM' then round((v_item ->> 'unitPriceUsd')::numeric, 6) end
    );
  end loop;

  if coalesce(p_finalize_invoice, true) then
    update public.shipments set invoice_finalized_at = v_now where id = v_id;
    v_entry := public.post_invoice_accounting(v_id);
    if v_entry.id is null or v_entry.status <> 'POSTED' then
      raise exception 'The invoice could not be posted to accounting.';
    end if;
  end if;

  insert into public.shipment_create_requests (
    request_id, shipment_id, tracking_number, invoice_number, actor_id, request_payload
  ) values (
    p_request_id, v_id, v_numbers.tracking_number, v_numbers.invoice_number, v_actor, v_payload
  );

  select to_jsonb(shipment) || jsonb_build_object(
    'shipment_items', (select coalesce(jsonb_agg(to_jsonb(item) order by item.sort_order), '[]'::jsonb)
      from public.shipment_items as item where item.shipment_id = shipment.id),
    'shipment_status_history', (select coalesce(jsonb_agg(to_jsonb(event) order by event.changed_at), '[]'::jsonb)
      from public.shipment_status_history as event where event.shipment_id = shipment.id)
  ) into v_result
  from public.shipments as shipment where shipment.id = v_id;
  return jsonb_build_object('requestId', p_request_id, 'replayed', false, 'shipment', v_result);
end;
$$;

revoke all on function public.create_shipment(uuid, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.create_shipment(uuid, jsonb, jsonb, boolean) to authenticated;

create or replace function public.correct_shipment_invoice(
  p_shipment_id text, p_changes jsonb, p_reason text,
  p_expected_revision integer, p_request_id uuid
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_role text;
  v_profile jsonb;
  v_before public.shipments%rowtype;
  v_after public.shipments%rowtype;
  v_existing public.shipment_invoice_corrections%rowtype;
  v_payload jsonb;
  v_before_json jsonb;
  v_result jsonb;
  v_currency text;
  v_measurement numeric(14,6);
  v_rate numeric(14,6);
  v_fx numeric(18,6);
  v_fx_date date;
  v_usd numeric(18,2);
  v_freight numeric(18,2);
  v_other numeric(18,2);
  v_discount numeric(18,2);
  v_net numeric(18,2);
  v_paid numeric(18,2);
  v_billable numeric(18,2);
  v_old_entry uuid;
  v_entry public.journal_entries%rowtype;
  v_item jsonb;
  v_item_count integer;
  v_per_item numeric(18,2) := 0;
  v_price numeric;
  v_flag text := coalesce(current_setting('app.invoice_amend_authorized', true), 'false');
  v_item_flag text := coalesce(current_setting('app.shipment_correction_authorized', true), 'false');
begin
  select profile.name, profile.role, to_jsonb(profile) into v_actor_name, v_role, v_profile from public.staff_profiles profile
    where profile.id = v_actor and profile.active and not profile.must_change_password;
  if v_actor_name is null or v_role not in ('Admin', 'Manager') then
    raise exception 'Correcting a shipment invoice requires an active Manager or Admin session.';
  end if;
  if v_role <> 'Admin' and v_profile->>'permissions_mode' = 'CUSTOM' and not (
    coalesce(v_profile->'permissions', '[]'::jsonb) ? 'shipments.edit' and
    coalesce(v_profile->'permissions', '[]'::jsonb) ? 'invoices.edit'
  ) then raise exception 'Shipment and invoice editing permissions are required.'; end if;
  if p_request_id is null or nullif(btrim(p_reason), '') is null then
    raise exception 'A request ID and correction reason are required.';
  end if;
  if jsonb_typeof(p_changes) is distinct from 'object' then raise exception 'Correction details are required.'; end if;
  v_payload := jsonb_build_object('changes', p_changes, 'reason', btrim(p_reason), 'expectedRevision', p_expected_revision);

  -- Serialize retries as well as payment/extra-charge writes on this shipment.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_before from public.shipments where id = p_shipment_id for update;
  if v_before.id is null then raise exception 'Shipment not found.'; end if;
  select * into v_existing from public.shipment_invoice_corrections where request_id = p_request_id;
  if v_existing.request_id is not null then
    if v_existing.shipment_id is distinct from p_shipment_id or v_existing.request_payload <> v_payload then
      raise exception 'This request ID was already used for a different correction.';
    end if;
    return v_existing.result;
  end if;
  if v_before.voided_at is not null then raise exception 'A voided shipment cannot be corrected.'; end if;
  if v_before.invoice_finalized_at is null then raise exception 'Only a finalized invoice can be corrected.'; end if;
  if p_expected_revision is distinct from v_before.invoice_revision then
    raise exception 'The invoice changed while you were editing. Refresh and reopen Edit Shipment.';
  end if;

  if exists (select 1 from jsonb_object_keys(p_changes) as key where key not in (
    'customerName','customerPhone','customerEmail','origin','destination','destinationCity',
    'description','notes','measurement','rateUsd','currency','exchangeRate','exchangeRateDate',
    'otherCharges','discount','discountReason','items'
  )) then raise exception 'Unsupported shipment correction field.'; end if;
  if nullif(btrim(p_changes->>'customerName'), '') is null
    or nullif(btrim(p_changes->>'origin'), '') is null
    or nullif(btrim(p_changes->>'destination'), '') is null
    or nullif(btrim(p_changes->>'destinationCity'), '') is null
    or nullif(btrim(p_changes->>'description'), '') is null then
    raise exception 'Customer name, route, destination city and cargo description are required.';
  end if;
  v_currency := p_changes->>'currency';
  if v_currency is null or v_currency not in ('USD','TZS','AED') then raise exception 'Invalid invoice currency.'; end if;
  v_measurement := (p_changes->>'measurement')::numeric;
  v_rate := (p_changes->>'rateUsd')::numeric;
  v_other := round((p_changes->>'otherCharges')::numeric, 2);
  v_discount := round((p_changes->>'discount')::numeric, 2);
  v_fx := case when v_currency = 'USD' then 1 else (p_changes->>'exchangeRate')::numeric end;
  v_fx_date := nullif(p_changes->>'exchangeRateDate', '')::date;
  if v_measurement is null or v_rate is null or v_fx is null or v_other is null or v_discount is null
    or v_measurement::text in ('NaN','Infinity','-Infinity') or v_rate::text in ('NaN','Infinity','-Infinity')
    or v_fx::text in ('NaN','Infinity','-Infinity') or v_other::text in ('NaN','Infinity','-Infinity')
    or v_discount::text in ('NaN','Infinity','-Infinity')
    or v_measurement < 0 or v_rate <= 0 or v_fx <= 0 or v_other < 0 or v_discount < 0 then
    raise exception 'Enter finite positive weight/CBM, rate and exchange rate, and nonnegative charges and discount.';
  end if;
  -- Per-piece items keep their stored price unless the correction names a new one.
  if jsonb_typeof(p_changes->'items') = 'array' then
    for v_item in select * from jsonb_array_elements(p_changes->'items') loop
      if nullif(v_item->>'unitPriceUsd', '') is not null then
        v_price := (v_item->>'unitPriceUsd')::numeric;
        if v_price <= 0 or v_price::text in ('NaN', 'Infinity') or not exists (
          select 1 from public.shipment_items where id::text = v_item->>'id'
            and shipment_id = p_shipment_id and charge_basis = 'PER_ITEM'
        ) then raise exception 'A price per piece must be greater than zero and belong to an item charged per piece.'; end if;
      end if;
    end loop;
  end if;
  select coalesce(sum(round(item.quantity * round(coalesce(
      (select nullif(change->>'unitPriceUsd', '')::numeric from jsonb_array_elements(
        case when jsonb_typeof(p_changes->'items') = 'array' then p_changes->'items' else '[]'::jsonb end) as change
        where change->>'id' = item.id::text limit 1),
      item.unit_price_usd), 6), 2)), 0)
    into v_per_item
    from public.shipment_items as item
    where item.shipment_id = p_shipment_id and item.charge_basis = 'PER_ITEM';
  if v_measurement = 0 and v_per_item = 0 then
    raise exception 'Enter finite positive weight/CBM, rate and exchange rate, and nonnegative charges and discount.';
  end if;
  if v_currency <> 'USD' and (v_fx_date is null or v_fx_date > current_date) then
    raise exception 'A valid exchange rate date is required.';
  end if;
  if v_discount > 0 and nullif(btrim(p_changes->>'discountReason'), '') is null then
    raise exception 'A discount reason is required.';
  end if;
  v_usd := round(v_measurement * v_rate, 2) + v_per_item;
  v_freight := round(v_usd * v_fx, case when v_currency = 'TZS' then 0 else 2 end);
  v_net := round(v_freight + v_other - v_discount, 2);
  if v_net <= 0 then raise exception 'The invoice after discount must be greater than zero.'; end if;

  if v_currency is distinct from coalesce(v_before.invoice_currency, v_before.currency) and (
    exists (select 1 from public.payment_records where shipment_id = p_shipment_id and status = 'POSTED') or
    exists (select 1 from public.cargo_extra_charges where shipment_id = p_shipment_id and status = 'ACTIVE') or
    exists (select 1 from public.expenses where shipment_id = p_shipment_id and status = 'POSTED')
  ) then raise exception 'Currency cannot change while posted payments, active cargo charges or posted shipment expenses exist.'; end if;
  select coalesce(sum(amount), 0) into v_paid from public.payment_records
    where shipment_id = p_shipment_id and status = 'POSTED';
  if v_paid > 0 and v_fx is distinct from (case v_before.invoice_currency
    when 'USD' then 1 when 'TZS' then v_before.usd_to_tzs_rate_used when 'AED' then v_before.usd_to_aed_rate_used end) then
    raise exception 'The exchange rate cannot change while posted payments exist.';
  end if;
  select coalesce(sum(amount), 0) into v_billable from public.cargo_extra_charges
    where shipment_id = p_shipment_id and status = 'ACTIVE' and charge_direction = 'billable_to_customer';
  if v_paid > v_net + v_billable + 0.01 then raise exception 'The corrected Total Due cannot be less than payments already posted.'; end if;

  if jsonb_typeof(p_changes->'items') is distinct from 'array' then raise exception 'Cargo item descriptions are required.'; end if;
  perform 1 from public.shipment_items where shipment_id = p_shipment_id for update;
  select count(*) into v_item_count from public.shipment_items where shipment_id = p_shipment_id;
  if jsonb_array_length(p_changes->'items') <> v_item_count
    or (select count(distinct item->>'id') from jsonb_array_elements(p_changes->'items') item) <> v_item_count then
    raise exception 'Cargo items changed. Refresh before correcting this shipment.';
  end if;
  for v_item in select * from jsonb_array_elements(p_changes->'items') loop
    if nullif(btrim(v_item->>'description'), '') is null or not exists (
      select 1 from public.shipment_items where id::text = v_item->>'id' and shipment_id = p_shipment_id
    ) then raise exception 'Every cargo item must belong to this shipment and have a description.'; end if;
  end loop;
  v_before_json := to_jsonb(v_before) || jsonb_build_object('shipment_items', (
    select coalesce(jsonb_agg(to_jsonb(item) order by sort_order), '[]'::jsonb)
    from public.shipment_items item where shipment_id = p_shipment_id
  ));

  -- Find a missing invoice link without issuing duplicate revenue.
  select id into v_old_entry from public.journal_entries
    where reference_type = 'INVOICE' and reference_id = p_shipment_id and status = 'POSTED'
    order by created_at desc limit 1;
  if (select count(*) from public.journal_entries where reference_type = 'INVOICE'
    and reference_id = p_shipment_id and status = 'POSTED') > 1 then
    raise exception 'Multiple posted invoice journals exist. Resolve the ledger before correcting this invoice.';
  end if;
  perform set_config('app.invoice_amend_authorized', 'true', true);
  perform set_config('app.shipment_correction_authorized', 'true', true);
  update public.shipments set
    customer_name_snapshot = btrim(p_changes->>'customerName'),
    customer_phone_snapshot = btrim(p_changes->>'customerPhone'),
    customer_email_snapshot = btrim(p_changes->>'customerEmail'),
    origin = btrim(p_changes->>'origin'), destination = btrim(p_changes->>'destination'),
    destination_city = btrim(p_changes->>'destinationCity'), description = btrim(p_changes->>'description'),
    notes = nullif(btrim(p_changes->>'notes'), ''),
    weight_kg = case when shipment_type = 'Air Cargo' then v_measurement else weight_kg end,
    volume_cbm = case when shipment_type = 'Sea Cargo' then v_measurement else volume_cbm end,
    pricing_unit = case when shipment_type = 'Air Cargo' then 'KG' else 'CBM' end,
    applied_rate_usd = v_rate,
    rate_overridden = v_rate is distinct from standard_rate_usd,
    override_reason = case when v_rate is distinct from standard_rate_usd then btrim(p_reason) else null end,
    overridden_by = case when v_rate is distinct from standard_rate_usd then v_actor else null end,
    override_timestamp = case when v_rate is distinct from standard_rate_usd then now() else null end,
    shipping_rate = 'USD ' || v_rate::text || ' / ' || case when shipment_type = 'Air Cargo' then 'KG' else 'CBM' end,
    base_currency = 'USD', base_amount_usd = v_usd, base_rate = v_freight, per_item_amount_usd = v_per_item,
    other_charges = v_other, discount = v_discount, discount_reason = nullif(btrim(p_changes->>'discountReason'), ''),
    currency = v_currency, invoice_currency = v_currency, total_amount = v_net, invoice_amount = v_net,
    usd_to_tzs_rate_used = case when v_currency = 'TZS' then v_fx else usd_to_tzs_rate_used end,
    usd_to_aed_rate_used = case when v_currency = 'AED' then v_fx else usd_to_aed_rate_used end,
    selected_exchange_rate = v_fx, exchange_rate_date = coalesce(v_fx_date, exchange_rate_date),
    amount_paid = v_paid, accounting_journal_entry_id = null,
    invoice_revision = invoice_revision + 1, invoice_amended_at = now(), invoice_amended_by = v_actor,
    invoice_amendment_reason = btrim(p_reason), updated_at = now()::text
  where id = p_shipment_id;
  for v_item in select * from jsonb_array_elements(p_changes->'items') loop
    update public.shipment_items set description = btrim(v_item->>'description'),
      unit_price_usd = case when charge_basis = 'PER_ITEM' and nullif(v_item->>'unitPriceUsd', '') is not null
        then round((v_item->>'unitPriceUsd')::numeric, 6) else unit_price_usd end,
      updated_at = now()
      where id::text = v_item->>'id' and shipment_id = p_shipment_id;
  end loop;
  if v_old_entry is not null then
    perform public.void_accounting_entry(v_old_entry, 'Shipment invoice correction: ' || btrim(p_reason));
  end if;
  v_entry := public.post_invoice_accounting(p_shipment_id);
  if v_entry.id is null or v_entry.status <> 'POSTED' then raise exception 'The corrected invoice could not be posted.'; end if;
  perform set_config('app.invoice_amend_authorized', v_flag, true);
  perform set_config('app.shipment_correction_authorized', v_item_flag, true);
  select * into v_after from public.shipments where id = p_shipment_id;
  v_result := jsonb_build_object('requestId', p_request_id, 'shipment', to_jsonb(v_after) || jsonb_build_object(
    'shipment_items', (select coalesce(jsonb_agg(to_jsonb(item) order by sort_order), '[]'::jsonb) from public.shipment_items item where shipment_id = p_shipment_id),
    'shipment_status_history', (select coalesce(jsonb_agg(to_jsonb(event) order by changed_at), '[]'::jsonb) from public.shipment_status_history event where shipment_id = p_shipment_id)
  ));
  insert into public.shipment_invoice_corrections
    (request_id, shipment_id, tracking_number, revision, reason, actor_id, actor_name, request_payload, before_snapshot, result)
  values (p_request_id, p_shipment_id, v_before.tracking_number, v_after.invoice_revision,
    btrim(p_reason), v_actor, v_actor_name, v_payload, v_before_json, v_result);
  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values ('SHIPMENT_INVOICE_CORRECTED', 'shipment', p_shipment_id, v_actor, v_actor_name,
    jsonb_build_object('requestId', p_request_id, 'revision', v_after.invoice_revision, 'reason', btrim(p_reason),
      'previousCurrency', v_before.invoice_currency, 'currency', v_currency,
      'previousInvoiceAmount', v_before.invoice_amount, 'invoiceAmount', v_net,
      'voidedJournalEntryId', v_old_entry, 'journalEntryId', v_entry.id));
  return v_result;
end;
$$;

revoke all on function public.correct_shipment_invoice(text, jsonb, text, integer, uuid) from public, anon;
grant execute on function public.correct_shipment_invoice(text, jsonb, text, integer, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage by location. Per item, after returns:
--   moved   = quantity in a Dispatched packing list, or, when packing lists
--             were not used, everything once the shipment is DISPATCHED+
--   Dubai   = what has not moved
--   transit = moved while the shipment is not yet ARRIVED
--   Dar     = moved while the shipment is ARRIVED (not yet collected)
-- A DELIVERED shipment's moved quantity has left storage.
-- ---------------------------------------------------------------------------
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
        when base.shipment_status in ('RECEIVED','PACKED') then 0
        else base.remaining_quantity
      end as moved_quantity
    from base
  )
  select
    located.shipment_item_id, located.item_code, located.description, located.unit,
    located.total_quantity, located.packed_quantity, located.dispatched_quantity,
    located.returned_quantity, located.storage_quantity,
    located.remaining_quantity - located.moved_quantity as dubai_quantity,
    case when located.shipment_status in ('RECEIVED','PACKED','DISPATCHED','ON_TRANSIT','IN_CUSTOMS')
      then located.moved_quantity else 0 end as in_transit_quantity,
    case when located.shipment_status = 'ARRIVED' then located.moved_quantity else 0 end as dar_quantity,
    located.shipment_id, located.tracking_number, located.shipment_status,
    located.customer_id, located.customer_name, located.last_updated
  from located;
$$;
revoke all on function public.inventory_item_locations() from public, anon, authenticated;

drop function if exists public.search_inventory(text, text, text, text, boolean, integer, integer);
create or replace function public.search_inventory(
  p_search text default null,
  p_customer_id text default null,
  p_tracking_number text default null,
  p_packing_status text default null,
  p_returned_only boolean default false,
  p_limit integer default 50,
  p_offset integer default 0,
  p_location text default null
)
returns table (
  shipment_item_id uuid, item_code text, description text, unit text,
  total_quantity numeric, packed_quantity numeric, dispatched_quantity numeric,
  returned_quantity numeric, storage_quantity numeric,
  dubai_quantity numeric, in_transit_quantity numeric, dar_quantity numeric,
  shipment_id text, tracking_number text, shipment_status text,
  customer_id text, customer_name text, last_updated timestamptz,
  total_count bigint
)
language plpgsql
security definer
stable
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.staff_profiles where id = auth.uid() and active
  ) then
    raise exception 'An active staff session is required.';
  end if;
  if p_packing_status is not null and p_packing_status not in ('NOT_PACKED','PARTIALLY_PACKED','FULLY_PACKED') then
    raise exception 'Unsupported packing status filter: %', p_packing_status;
  end if;
  if p_location is not null and p_location not in ('DUBAI','IN_TRANSIT','DAR') then
    raise exception 'Unsupported location filter: %', p_location;
  end if;

  return query
  select
    base.shipment_item_id, base.item_code, base.description, base.unit,
    base.total_quantity, base.packed_quantity, base.dispatched_quantity,
    base.returned_quantity, base.storage_quantity,
    base.dubai_quantity, base.in_transit_quantity, base.dar_quantity,
    base.shipment_id, base.tracking_number, base.shipment_status,
    base.customer_id, base.customer_name, base.last_updated,
    count(*) over() as total_count
  from public.inventory_item_locations() as base
  where (p_search is null or btrim(p_search) = '' or
      base.item_code ilike '%' || p_search || '%' or
      base.description ilike '%' || p_search || '%' or
      base.tracking_number ilike '%' || p_search || '%' or
      base.customer_name ilike '%' || p_search || '%')
    and (p_customer_id is null or base.customer_id = p_customer_id)
    and (p_tracking_number is null or btrim(p_tracking_number) = '' or base.tracking_number ilike '%' || p_tracking_number || '%')
    and (p_packing_status is null or
      (p_packing_status = 'NOT_PACKED' and base.packed_quantity <= 0) or
      (p_packing_status = 'PARTIALLY_PACKED' and base.packed_quantity > 0 and base.packed_quantity < base.total_quantity) or
      (p_packing_status = 'FULLY_PACKED' and base.packed_quantity >= base.total_quantity))
    and (not p_returned_only or base.returned_quantity > 0)
    and (p_location is null or
      (p_location = 'DUBAI' and base.dubai_quantity > 0) or
      (p_location = 'IN_TRANSIT' and base.in_transit_quantity > 0) or
      (p_location = 'DAR' and base.dar_quantity > 0))
  order by base.last_updated desc nulls last, base.tracking_number, base.item_code
  limit greatest(coalesce(p_limit, 50), 1)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;
revoke all on function public.search_inventory(text, text, text, text, boolean, integer, integer, text) from public, anon;
grant execute on function public.search_inventory(text, text, text, text, boolean, integer, integer, text) to authenticated;

create or replace function public.inventory_location_summary()
returns table (location text, shipment_count bigint, item_count bigint, quantity numeric)
language plpgsql
security definer
stable
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.staff_profiles where id = auth.uid() and active
  ) then
    raise exception 'An active staff session is required.';
  end if;
  return query
  select entry.location,
    count(distinct entry.shipment_id) filter (where entry.quantity > 0),
    count(*) filter (where entry.quantity > 0),
    coalesce(sum(entry.quantity), 0)
  from public.inventory_item_locations() as base
  cross join lateral (values
    ('DUBAI', base.shipment_id, base.dubai_quantity),
    ('IN_TRANSIT', base.shipment_id, base.in_transit_quantity),
    ('DAR', base.shipment_id, base.dar_quantity)
  ) as entry(location, shipment_id, quantity)
  group by entry.location;
end;
$$;
revoke all on function public.inventory_location_summary() from public, anon;
grant execute on function public.inventory_location_summary() to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261209090000', 'per_item_pricing_and_storage_locations') on conflict (version) do nothing;
