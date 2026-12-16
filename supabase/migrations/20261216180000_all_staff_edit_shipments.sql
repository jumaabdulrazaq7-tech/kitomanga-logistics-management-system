-- Every staff member can update shipment status and edit shipments
-- (brought over from the TWIGA app, 2026-12-14 change).
--
-- Until now only an Admin or Manager could skip/reverse a status stage or use
-- Edit Shipment. Now every active staff member can do both, as long as the
-- app records who changed what and when. Both RPCs already keep that trail
-- (shipment_status_history and shipment_invoice_corrections, plus
-- business_audit_log); this migration lifts the role checks and lets every
-- active staff member read the edit history so it can be shown in the app.
-- void_accounting_entry lets the Edit Shipment RPC (only) replace the invoice
-- journal for staff; voiding any other entry still needs a Manager or Admin.
-- A reason is still required for a status correction and for every edit.

set lock_timeout = '5s';
set statement_timeout = '120s';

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

  -- Every active staff member may skip or reverse a stage; a reason is still
  -- required and the change is kept in shipment_status_history (who, when).
  if v_is_correction then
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
  v_weight numeric(14,6);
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
  -- Every active staff member may edit a shipment. Who edited, when, why and
  -- the before/after values are kept in shipment_invoice_corrections and
  -- business_audit_log, and shown under "Change History" on the shipment.
  -- An Admin can still take the right away from one person with custom
  -- permissions (Staff Management) by removing "Edit shipments".
  if v_actor_name is null then
    raise exception 'Editing a shipment requires an active staff session.';
  end if;
  if v_role <> 'Admin' and v_profile->>'permissions_mode' = 'CUSTOM' and not (
    coalesce(v_profile->'permissions', '[]'::jsonb) ? 'shipments.edit'
  ) then raise exception 'The "Edit shipments" permission is required.'; end if;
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
    'otherCharges','discount','discountReason','items','weightKg'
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
  -- Sea Cargo is charged by CBM, so its weight (kg) is corrected on its own.
  -- Air Cargo weight is the charged measurement above.
  v_weight := nullif(btrim(p_changes->>'weightKg'), '')::numeric;
  if v_weight is not null and (v_weight::text in ('NaN','Infinity','-Infinity') or v_weight < 0) then
    raise exception 'Weight (kg) must be a finite number of zero or more.';
  end if;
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
    weight_kg = case when shipment_type = 'Air Cargo' then v_measurement else coalesce(v_weight, weight_kg) end,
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
      'previousWeightKg', v_before.weight_kg, 'weightKg', v_after.weight_kg,
      'voidedJournalEntryId', v_old_entry, 'journalEntryId', v_entry.id));
  return v_result;
end;
$$;

revoke all on function public.correct_shipment_invoice(text, jsonb, text, integer, uuid) from public, anon;
grant execute on function public.correct_shipment_invoice(text, jsonb, text, integer, uuid) to authenticated;


create or replace function public.void_accounting_entry(
  p_journal_entry_id uuid,
  p_reason text
)
returns public.journal_entries
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_role text;
  v_original public.journal_entries%rowtype;
  v_reversal public.journal_entries%rowtype;
begin
  select name, role into v_actor_name, v_role
  from public.staff_profiles
  where id = v_actor and active and not must_change_password;
  -- Edit Shipment (correct_shipment_invoice) replaces the invoice journal for
  -- any active staff member; it sets app.invoice_amend_authorized for its own
  -- transaction only. Voiding any other entry still needs a Manager or Admin.
  if v_role is null or (v_role not in ('Admin','Manager')
    and coalesce(current_setting('app.invoice_amend_authorized', true), 'false') <> 'true') then
    raise exception 'Voiding a posted entry requires Manager or Admin access.';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'A correction reason is required.';
  end if;

  select * into v_original from public.journal_entries
  where id = p_journal_entry_id for update;
  if v_original.id is null then raise exception 'Journal entry not found.'; end if;
  if v_original.status <> 'POSTED' then raise exception 'Only a posted journal can be voided.'; end if;
  if v_original.reversal_of is not null then raise exception 'A reversal entry cannot be voided again.'; end if;

  insert into public.journal_entries (
    entry_number, entry_date, description, reference_type, reference_id,
    currency, exchange_rate, original_amount, base_amount, reversal_of,
    correction_reason, created_by
  ) values (
    'TJE-' || to_char(current_date, 'YYYY') || '-' || lpad(nextval('public.journal_entry_number_seq')::text, 6, '0'),
    current_date, 'Reversal: ' || v_original.description, 'REVERSAL', v_original.id::text,
    v_original.currency, v_original.exchange_rate, v_original.original_amount,
    v_original.base_amount, v_original.id, btrim(p_reason), v_actor
  ) returning * into v_reversal;

  insert into public.journal_lines (
    journal_entry_id, account_id, description, debit, credit, original_debit, original_credit
  )
  select v_reversal.id, account_id, 'Reversal: ' || coalesce(description, v_original.description),
    credit, debit, original_credit, original_debit
  from public.journal_lines where journal_entry_id = v_original.id;

  update public.journal_entries set status = 'POSTED', posted_by = v_actor
  where id = v_reversal.id returning * into v_reversal;
  perform set_config('app.accounting_void_authorized', 'true', true);
  update public.journal_entries
  set status = 'VOIDED', voided_by = v_actor, voided_at = now(), correction_reason = btrim(p_reason)
  where id in (v_original.id, v_reversal.id);

  if v_original.reference_type = 'PAYMENT' then
    update public.payment_records set status = 'VOIDED' where id = v_original.reference_id;
  elsif v_original.reference_type = 'EXPENSE' then
    update public.expenses set status = 'VOIDED' where id = v_original.reference_id;
  elsif v_original.reference_type = 'OTHER_INCOME' then
    update public.other_income set status = 'VOIDED' where id::text = v_original.reference_id;
  end if;

  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values ('ACCOUNTING_ENTRY_VOIDED', 'journal_entry', v_original.id::text, v_actor, v_actor_name,
    jsonb_build_object('reason', btrim(p_reason), 'reversal_entry_id', v_reversal.id));
  select * into v_reversal from public.journal_entries where id = v_reversal.id;
  return v_reversal;
end;
$$;

revoke all on function public.void_accounting_entry(uuid, text) from public, anon;
grant execute on function public.void_accounting_entry(uuid, text) to authenticated;

-- Every active staff member can read the edit history of shipments.
drop policy if exists "managers read invoice corrections" on public.shipment_invoice_corrections;
drop policy if exists "staff read shipment edit history" on public.shipment_invoice_corrections;
create policy "staff read shipment edit history" on public.shipment_invoice_corrections
  for select to authenticated using (exists (
    select 1 from public.staff_profiles where id = (select auth.uid())
      and active and not must_change_password
  ));

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216180000', 'all_staff_edit_shipments') on conflict (version) do nothing;
