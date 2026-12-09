-- Per-piece prices in USD, AED (Dirham) or TZS.
-- shipment_items.unit_price is the price as entered, in price_currency;
-- unit_price_usd is that price converted with the shipment's exchange-rate
-- snapshot (6 decimals) and line_amount_usd stays quantity x unit_price_usd.
-- On the invoice a per-piece line in the invoice currency is billed exactly
-- as entered; other currencies go through USD:
--   invoice = round(weight/CBM USD x fx) + sum(line in invoice currency)
-- Existing per-piece items were all USD: unit_price = unit_price_usd.

set lock_timeout = '5s';
set statement_timeout = '120s';

alter table public.shipment_items
  add column if not exists unit_price numeric(18,6),
  add column if not exists price_currency text not null default 'USD';

alter table public.shipment_items drop constraint if exists shipment_items_price_currency_check;
alter table public.shipment_items add constraint shipment_items_price_currency_check
  check (price_currency in ('USD','TZS','AED'));

-- Backfill only: these rows are on finalized invoices, so the item guard is
-- paused for this one statement. Nothing but unit_price changes.
alter table public.shipment_items disable trigger trg_guard_finalized_shipment_items;
update public.shipment_items set unit_price = unit_price_usd
  where charge_basis = 'PER_ITEM' and unit_price is null;
alter table public.shipment_items enable trigger trg_guard_finalized_shipment_items;

alter table public.shipment_items drop constraint if exists shipment_items_charge_basis_check;
alter table public.shipment_items add constraint shipment_items_charge_basis_check check (
  (charge_basis = 'MEASUREMENT' and unit_price is null and unit_price_usd is null) or
  (charge_basis = 'PER_ITEM' and unit_price > 0 and unit_price_usd > 0)
);

-- A price in USD, TZS or AED as USD (6 decimals). Rates are USD -> currency.
create or replace function public.item_price_to_usd(
  p_price numeric, p_currency text, p_usd_to_tzs numeric, p_usd_to_aed numeric
) returns numeric language plpgsql immutable set search_path = '' as $$
declare v_rate numeric;
begin
  v_rate := case p_currency when 'USD' then 1 when 'TZS' then p_usd_to_tzs when 'AED' then p_usd_to_aed end;
  if p_currency not in ('USD','TZS','AED') then raise exception 'Unsupported price currency %.', p_currency; end if;
  if v_rate is null or v_rate <= 0 then
    raise exception 'An exchange rate for % is not available. Update Exchange Rates first.', p_currency;
  end if;
  return round(p_price / v_rate, 6);
end;
$$;

-- One per-piece line in the invoice currency: exact when the price is already
-- in that currency, otherwise its USD line converted at the invoice rate.
create or replace function public.item_line_in_currency(
  p_quantity numeric, p_price numeric, p_price_currency text, p_price_usd numeric,
  p_target_currency text, p_target_fx numeric
) returns numeric language sql immutable set search_path = '' as $$
  select case when p_price_currency = p_target_currency
    then round(p_quantity * p_price, case when p_target_currency = 'TZS' then 0 else 2 end)
    else round(round(p_quantity * p_price_usd, 2) * p_target_fx, case when p_target_currency = 'TZS' then 0 else 2 end)
  end
$$;
revoke all on function public.item_price_to_usd(numeric, text, numeric, numeric) from public, anon;
revoke all on function public.item_line_in_currency(numeric, numeric, text, numeric, text, numeric) from public, anon;
grant execute on function public.item_price_to_usd(numeric, text, numeric, numeric) to authenticated;
grant execute on function public.item_line_in_currency(numeric, numeric, text, numeric, text, numeric) to authenticated;

-- Finalized items: description and per-piece price may change, only inside
-- the correction RPC.
create or replace function public.guard_finalized_shipment_items()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare v_shipment_id text; v_allocated numeric(14,3) := 0;
begin
  v_shipment_id := case when tg_op = 'DELETE' then old.shipment_id else new.shipment_id end;
  if exists (select 1 from public.shipments where id = v_shipment_id and invoice_finalized_at is not null) then
    if tg_op = 'UPDATE'
      and coalesce(current_setting('app.shipment_correction_authorized', true), 'false') = 'true'
      and (to_jsonb(new) - 'description' - 'unit_price' - 'unit_price_usd' - 'line_amount_usd' - 'updated_at')
        = (to_jsonb(old) - 'description' - 'unit_price' - 'unit_price_usd' - 'line_amount_usd' - 'updated_at') then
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
  v_price_currency text;
  v_unit_price_usd numeric;
  v_per_item_invoice numeric(18,2) := 0;
  v_invoice_currency text;
  v_invoice_fx numeric;
  v_tzs numeric;
  v_aed numeric;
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
  -- the weight/CBM freight. The price may be in USD, AED or TZS; it is
  -- converted to USD with this shipment's exchange-rate snapshot, and a price
  -- in the invoice currency is billed exactly as entered.
  v_tzs := nullif(p_shipment ->> 'usdToTzsRateUsed', '')::numeric;
  v_aed := nullif(p_shipment ->> 'usdToAedRateUsed', '')::numeric;
  v_invoice_currency := coalesce(nullif(p_shipment ->> 'invoiceCurrency', ''), 'USD');
  v_invoice_fx := case v_invoice_currency when 'USD' then 1 when 'TZS' then v_tzs when 'AED' then v_aed end;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_basis := coalesce(nullif(v_item ->> 'chargeBasis', ''), 'MEASUREMENT');
    if v_basis not in ('MEASUREMENT', 'PER_ITEM') then
      raise exception 'Unsupported item charge basis.';
    end if;
    if v_basis = 'PER_ITEM' then
      v_price_currency := coalesce(nullif(v_item ->> 'priceCurrency', ''), 'USD');
      v_unit_price := coalesce(nullif(v_item ->> 'unitPrice', ''), nullif(v_item ->> 'unitPriceUsd', ''))::numeric;
      if v_unit_price is null or v_unit_price <= 0 or v_unit_price::text in ('NaN', 'Infinity') then
        raise exception 'Every item charged per piece needs a price per piece greater than zero.';
      end if;
      v_unit_price_usd := public.item_price_to_usd(v_unit_price, v_price_currency, v_tzs, v_aed);
      if v_invoice_fx is null then raise exception 'An exchange rate for % is not available.', v_invoice_currency; end if;
      v_per_item := v_per_item + round(coalesce((v_item ->> 'quantity')::numeric, 0) * v_unit_price_usd, 2);
      v_per_item_invoice := v_per_item_invoice + public.item_line_in_currency(
        coalesce((v_item ->> 'quantity')::numeric, 0), v_unit_price, v_price_currency, v_unit_price_usd,
        v_invoice_currency, v_invoice_fx);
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
  if v_per_item > 0 and (
    abs(coalesce((p_shipment ->> 'baseAmountUsd')::numeric, 0) - (v_freight_usd + v_per_item)) > 0.01 or
    abs(coalesce((p_shipment ->> 'invoiceAmount')::numeric, 0) - (
      round(v_freight_usd * v_invoice_fx, case when v_invoice_currency = 'TZS' then 0 else 2 end) + v_per_item_invoice)) > 0.01
  ) then
    raise exception 'The shipment total does not match weight/CBM and per-item prices. Refresh and try again.';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_index := v_index + 1;
    if nullif(btrim(v_item ->> 'description'), '') is null or coalesce((v_item ->> 'quantity')::numeric, 0) <= 0 then
      raise exception 'Every cargo item needs a description and quantity greater than zero.';
    end if;
    v_basis := coalesce(nullif(v_item ->> 'chargeBasis', ''), 'MEASUREMENT');
    v_price_currency := case when v_basis = 'PER_ITEM' then coalesce(nullif(v_item ->> 'priceCurrency', ''), 'USD') else 'USD' end;
    v_unit_price := case when v_basis = 'PER_ITEM'
      then round(coalesce(nullif(v_item ->> 'unitPrice', ''), nullif(v_item ->> 'unitPriceUsd', ''))::numeric, 6) end;
    insert into public.shipment_items (shipment_id, item_number, description, quantity, unit, sort_order,
      charge_basis, unit_price, price_currency, unit_price_usd)
    values (
      v_id,
      coalesce((v_item ->> 'itemNumber')::integer, v_index),
      btrim(v_item ->> 'description'),
      (v_item ->> 'quantity')::numeric,
      coalesce(nullif(v_item ->> 'unit', ''), 'PCS'),
      coalesce((v_item ->> 'sortOrder')::integer, v_index - 1),
      v_basis,
      v_unit_price,
      v_price_currency,
      case when v_basis = 'PER_ITEM' then public.item_price_to_usd(v_unit_price, v_price_currency, v_tzs, v_aed) end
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
  v_per_item_invoice numeric(18,2) := 0;
  v_tzs numeric;
  v_aed numeric;
  v_line record;
  v_price_usd numeric;
  v_new_prices jsonb := '[]'::jsonb;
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
  -- Per-piece items keep their stored price (in its own currency) unless the
  -- correction names a new one. USD values are recalculated with the
  -- corrected exchange rate for the invoice currency.
  if jsonb_typeof(p_changes->'items') = 'array' then
    for v_item in select * from jsonb_array_elements(p_changes->'items') loop
      if coalesce(nullif(v_item->>'unitPrice', ''), nullif(v_item->>'unitPriceUsd', '')) is not null then
        v_price := coalesce(nullif(v_item->>'unitPrice', ''), nullif(v_item->>'unitPriceUsd', ''))::numeric;
        if v_price <= 0 or v_price::text in ('NaN', 'Infinity') or not exists (
          select 1 from public.shipment_items where id::text = v_item->>'id'
            and shipment_id = p_shipment_id and charge_basis = 'PER_ITEM'
        ) then raise exception 'A price per piece must be greater than zero and belong to an item charged per piece.'; end if;
      end if;
    end loop;
  end if;
  v_tzs := case when v_currency = 'TZS' then v_fx else v_before.usd_to_tzs_rate_used end;
  v_aed := case when v_currency = 'AED' then v_fx else v_before.usd_to_aed_rate_used end;
  for v_line in
    select item.id, item.quantity, item.price_currency, round(coalesce((
      select coalesce(nullif(change->>'unitPrice', ''), nullif(change->>'unitPriceUsd', ''))::numeric
      from jsonb_array_elements(case when jsonb_typeof(p_changes->'items') = 'array' then p_changes->'items' else '[]'::jsonb end) as change
      where change->>'id' = item.id::text limit 1), item.unit_price), 6) as price
    from public.shipment_items as item
    where item.shipment_id = p_shipment_id and item.charge_basis = 'PER_ITEM'
  loop
    v_price_usd := public.item_price_to_usd(v_line.price, v_line.price_currency, v_tzs, v_aed);
    v_per_item := v_per_item + round(v_line.quantity * v_price_usd, 2);
    v_per_item_invoice := v_per_item_invoice + public.item_line_in_currency(
      v_line.quantity, v_line.price, v_line.price_currency, v_price_usd, v_currency, v_fx);
    v_new_prices := v_new_prices || jsonb_build_object('id', v_line.id, 'price', v_line.price, 'usd', v_price_usd);
  end loop;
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
  v_freight := round(round(v_measurement * v_rate, 2) * v_fx, case when v_currency = 'TZS' then 0 else 2 end) + v_per_item_invoice;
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
    update public.shipment_items set description = btrim(v_item->>'description'), updated_at = now()
      where id::text = v_item->>'id' and shipment_id = p_shipment_id;
  end loop;
  for v_item in select * from jsonb_array_elements(v_new_prices) loop
    update public.shipment_items set unit_price = (v_item->>'price')::numeric,
      unit_price_usd = (v_item->>'usd')::numeric, updated_at = now()
      where id::text = v_item->>'id' and shipment_id = p_shipment_id
        and (unit_price is distinct from (v_item->>'price')::numeric or unit_price_usd is distinct from (v_item->>'usd')::numeric);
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

insert into supabase_migrations.schema_migrations (version, name)
values ('20261209150000', 'per_item_price_currency') on conflict (version) do nothing;
