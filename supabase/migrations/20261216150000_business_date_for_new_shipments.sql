-- New shipments are dated in the company's time zone.
--
-- create_shipment stored created_at as the UTC date, while the document
-- numbers (KML-SHP-YYYYMMDD-...) use the company time zone (Company Settings,
-- Asia/Dubai by default). Between midnight in Dubai and midnight UTC a new
-- shipment therefore carried yesterday's date, and the dashboard's "Received
-- Today" missed it. business_today() returns today's date in the company time
-- zone, and create_shipment now uses it. The function body is otherwise
-- unchanged from 20261209150000_per_item_price_currency.sql.

create or replace function public.business_today()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_zone text;
begin
  select nullif(btrim(document_number_timezone), '') into v_zone
  from public.company_settings where id = 'default';
  begin
    return to_char(now() at time zone coalesce(v_zone, 'Asia/Dubai'), 'YYYY-MM-DD');
  exception when others then
    return to_char(now() at time zone 'Asia/Dubai', 'YYYY-MM-DD');
  end;
end;
$$;

revoke all on function public.business_today() from public, anon;
grant execute on function public.business_today() to authenticated;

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
  v_today text := public.business_today();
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

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216150000', 'business_date_for_new_shipments') on conflict (version) do nothing;
