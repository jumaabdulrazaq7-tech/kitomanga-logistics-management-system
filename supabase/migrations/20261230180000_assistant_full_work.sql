-- What ChatGPT and Claude could not do yet (ai-assistant Edge Function), added
-- as normal business functions with the same role checks as everything else:
--   * payments in another currency than the invoice, and advances (money a
--     customer paid beyond their invoices, kept for later invoices);
--   * correcting the cargo items of an issued invoice (quantity, new, removed);
--   * secure links to documents made from saved data, without uploading a PDF;
--   * reports as tables;
--   * several entries saved together, all or none.
-- Deleting and voiding shipments are not among them, on purpose.
begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Advances and payments in another currency
-- ---------------------------------------------------------------------------
insert into public.accounting_accounts (code, name, account_type, normal_balance, system_account, allow_manual_posting)
values ('2050', 'Customer Advances', 'LIABILITY', 'CREDIT', true, false),
       ('4095', 'Exchange Gain / Loss', 'REVENUE', 'CREDIT', true, false)
on conflict (code) do nothing;

-- PAYMENT: money received for one invoice. ADVANCE: money received that no
-- invoice needed yet (no shipment). FROM_ADVANCE: part of an advance used on an
-- invoice; no new money comes in.
alter table public.payment_records
  add column if not exists kind text not null default 'PAYMENT',
  add column if not exists customer_id text references public.customers (id) on delete restrict,
  add column if not exists advance_payment_id text references public.payment_records (id) on delete restrict,
  add column if not exists received_amount numeric(18,2),
  add column if not exists received_currency text,
  add column if not exists received_rate numeric(18,6);
alter table public.payment_records drop constraint if exists payment_records_kind_check;
alter table public.payment_records add constraint payment_records_kind_check check (
  (kind = 'PAYMENT' and advance_payment_id is null)
  or (kind = 'ADVANCE' and shipment_id is null and customer_id is not null and advance_payment_id is null)
  or (kind = 'FROM_ADVANCE' and advance_payment_id is not null)
);
create index if not exists payment_records_customer_idx on public.payment_records (customer_id) where customer_id is not null;
create index if not exists payment_records_advance_idx on public.payment_records (advance_payment_id) where advance_payment_id is not null;

create or replace function public.guard_payment_requires_posted_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- An advance has no invoice yet; the table's own check keeps it shipment-free.
  if new.kind = 'ADVANCE' then return new; end if;
  if not exists (
    select 1 from public.shipments as shipment
    join public.journal_entries as entry on entry.id = shipment.accounting_journal_entry_id
    where shipment.id = new.shipment_id and entry.status = 'POSTED'
  ) then
    raise exception 'The related invoice must be posted before receiving payment.';
  end if;
  return new;
end;
$$;

create or replace function public.guard_used_advance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.kind = 'ADVANCE' and old.status = 'POSTED' and new.status <> 'POSTED' and exists (
    select 1 from public.payment_records where advance_payment_id = old.id and status = 'POSTED'
  ) then
    raise exception 'Part of advance % has been used on invoices. Refund those payments first.', old.receipt_number;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_used_advance on public.payment_records;
create trigger trg_guard_used_advance before update of status on public.payment_records
  for each row execute function public.guard_used_advance();

/* What is left of an advance, in its own currency. */
create or replace function public.advance_left(p_payment_id text)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select advance.amount - coalesce((
    select sum(used.received_amount) from public.payment_records as used
    where used.advance_payment_id = advance.id and used.status = 'POSTED'), 0)
  from public.payment_records as advance
  where advance.id = p_payment_id and advance.kind = 'ADVANCE' and advance.status = 'POSTED'
$$;

/* The latest rate on or before a day, as units of the currency for 1 USD. */
create or replace function public.usd_rate_on(p_currency text, p_date date)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_currency = 'USD' then 1 else (
    select case p_currency when 'TZS' then usd_to_tzs when 'AED' then usd_to_aed end
    from public.exchange_rates where base_currency = 'USD' and rate_date <= p_date order by rate_date desc limit 1) end
$$;

/* Rates are said the usual way round: TZS for 1 USD, AED for 1 USD, TZS for 1 AED. */
create or replace function public.convert_at_rate(p_amount numeric, p_from text, p_to text, p_rate numeric)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case
    when p_from = p_to then p_amount
    when array_position(array['USD','AED','TZS'], p_from) < array_position(array['USD','AED','TZS'], p_to) then round(p_amount * p_rate, 2)
    else round(p_amount / p_rate, 2) end
$$;

-- Internal: saves one payment row and its journal entry. Money in (or an
-- advance) is debited at what it is worth in USD, the invoice is credited at
-- its own rate, and the difference is an exchange gain or loss.
create or replace function public.post_settlement(
  p_kind text, p_customer_id text, p_shipment_id text, p_amount numeric, p_currency text,
  p_received numeric, p_received_currency text, p_rate numeric, p_received_usd numeric, p_debit_account text,
  p_method text, p_date date, p_note text, p_key uuid, p_advance_id text, p_actor uuid, p_actor_email text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.payment_records%rowtype;
  v_shipment public.shipments%rowtype;
  v_invoice_rate numeric(18,6);
  v_credit_usd numeric(18,2);
  v_gain numeric(18,2);
  v_debit uuid;
  v_credit uuid;
  v_entry uuid;
begin
  if p_kind = 'ADVANCE' then
    v_credit_usd := p_received_usd;
    v_invoice_rate := public.usd_rate_on(p_currency, p_date);
  else
    select * into v_shipment from public.shipments where id = p_shipment_id;
    v_invoice_rate := case p_currency when 'USD' then 1 when 'TZS' then v_shipment.usd_to_tzs_rate_used else v_shipment.usd_to_aed_rate_used end;
    v_credit_usd := public.accounting_reporting_amount(p_currency, p_amount, v_invoice_rate);
  end if;
  if not (p_received_usd > 0 and v_credit_usd > 0) then raise exception 'The amount is too small to post.'; end if;
  v_gain := p_received_usd - v_credit_usd;

  insert into public.payment_records (
    id, receipt_number, kind, customer_id, shipment_id, advance_payment_id, amount, currency, method, date, note,
    received_amount, received_currency, received_rate, status, idempotency_key, created_at, created_by
  ) values (
    gen_random_uuid()::text, public.next_document_number('RECEIPT'), p_kind, p_customer_id, p_shipment_id, p_advance_id,
    p_amount, p_currency, btrim(p_method), p_date::text, nullif(btrim(p_note), ''),
    case when p_kind = 'ADVANCE' then null else p_received end, case when p_kind = 'ADVANCE' then null else p_received_currency end,
    case when p_received_currency is distinct from p_currency then p_rate end,
    'DRAFT', p_key, now()::text, p_actor_email
  ) returning * into v_payment;

  select id into v_debit from public.accounting_accounts where code = p_debit_account and active;
  select id into v_credit from public.accounting_accounts where code = case when p_kind = 'ADVANCE' then '2050' else '1100' end and active;
  if v_debit is null or v_credit is null then raise exception 'Required accounting accounts are not configured.'; end if;
  insert into public.journal_entries (
    entry_number, entry_date, description, reference_type, reference_id, currency, exchange_rate, original_amount, base_amount, created_by
  ) values (
    'TJE-' || to_char(current_date, 'YYYY') || '-' || lpad(nextval('public.journal_entry_number_seq')::text, 6, '0'),
    p_date, case p_kind when 'ADVANCE' then 'Advance ' when 'FROM_ADVANCE' then 'Advance used, receipt ' else 'Payment ' end || v_payment.receipt_number,
    'PAYMENT', v_payment.id, p_received_currency, round(p_received / p_received_usd, 6), p_received, p_received_usd, p_actor
  ) returning id into v_entry;
  insert into public.journal_lines (journal_entry_id, account_id, description, debit, credit, original_debit, original_credit)
  values
    (v_entry, v_debit, case when p_kind = 'FROM_ADVANCE' then 'Customer advance used' else 'Customer payment received' end, p_received_usd, 0, p_received, 0),
    (v_entry, v_credit, case when p_kind = 'ADVANCE' then 'Customer advance' else 'Reduce accounts receivable' end, 0, v_credit_usd, 0, p_received);
  if v_gain <> 0 then
    insert into public.journal_lines (journal_entry_id, account_id, description, debit, credit)
    select v_entry, id, 'Exchange difference', greatest(-v_gain, 0), greatest(v_gain, 0) from public.accounting_accounts where code = '4095';
  end if;
  update public.journal_entries set status = 'POSTED', posted_by = p_actor where id = v_entry;
  update public.payment_records set status = 'POSTED', receiving_account_id = v_debit, exchange_rate = v_invoice_rate,
    reporting_amount = p_received_usd, accounting_journal_entry_id = v_entry
  where id = v_payment.id returning * into v_payment;
  return to_jsonb(v_payment);
end;
$$;

-- Money from a customer, or an advance they already paid, spread over their
-- unpaid invoices in one currency, oldest first. The currency may differ from
-- the invoices' (p_rate says how they were converted), and what is left over
-- can be kept as an advance.
create or replace function public.receive_payment(
  p_customer_id text, p_shipment_ids text[], p_invoice_currency text, p_amount numeric, p_currency text, p_rate numeric,
  p_keep_advance boolean, p_method text, p_date date, p_note text, p_request_id uuid,
  p_account text default '1010', p_advance_id text default null, p_combined_invoice_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_email text;
  v_batch public.customer_payment_batches%rowtype;
  v_advance public.payment_records%rowtype;
  v_amount numeric(18,2) := round(p_amount, 2);
  v_worth numeric(18,2);
  v_owed numeric(18,2) := 0;
  v_left numeric(18,2);
  v_received_left numeric(18,2);
  v_part numeric(18,2);
  v_received numeric(18,2);
  v_usd numeric(18,2);
  v_day_rate numeric;
  v_row record;
  v_payment jsonb;
  v_payments jsonb := '[]'::jsonb;
  v_advance_saved jsonb;
  v_ids text[] := '{}';
  v_result jsonb;
begin
  select email into v_email from public.staff_profiles where id = v_actor and active and not must_change_password;
  if v_email is null then raise exception 'An active staff session is required.'; end if;
  if p_request_id is null then raise exception 'A request id is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('customer-payment:' || p_request_id::text, 0));
  select * into v_batch from public.customer_payment_batches where idempotency_key = p_request_id;
  if v_batch.idempotency_key is not null then
    if v_batch.customer_id is distinct from p_customer_id or v_batch.amount is distinct from v_amount or v_batch.currency is distinct from p_currency then
      raise exception 'This request id was already used for a different payment.';
    end if;
    return v_batch.result;
  end if;

  if v_amount is null or v_amount <= 0 then raise exception 'Payment amount must be greater than zero.'; end if;
  if p_currency not in ('USD','TZS','AED') or p_invoice_currency not in ('USD','TZS','AED') then raise exception 'Unsupported payment currency.'; end if;
  if p_currency <> p_invoice_currency and not coalesce(p_rate > 0, false) then raise exception 'Give the exchange rate used for this payment.'; end if;
  if nullif(btrim(p_method), '') is null then raise exception 'Payment method is required.'; end if;
  if p_date is null then raise exception 'Payment date is required.'; end if;
  if p_account not in ('1000','1010') then raise exception 'Payments may be received into Cash or Bank only.'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id) then raise exception 'Customer not found.'; end if;

  if p_advance_id is not null then
    select * into v_advance from public.payment_records where id = p_advance_id for update;
    if v_advance.id is null or v_advance.kind <> 'ADVANCE' or v_advance.customer_id <> p_customer_id or v_advance.currency <> p_currency then
      raise exception 'Advance not found.';
    end if;
    if v_amount > coalesce(public.advance_left(p_advance_id), 0) then raise exception 'Advance % does not have that much left.', v_advance.receipt_number; end if;
  end if;

  -- Fixed lock order, so two people paying at once cannot both use one balance.
  perform 1 from public.shipments as shipment
  where shipment.customer_id = p_customer_id and (p_shipment_ids is null or shipment.id = any (p_shipment_ids))
  order by shipment.created_at, shipment.id for update;
  select coalesce(sum(round(public.shipment_invoice_balance(shipment.id), 2)), 0) into v_owed
  from public.shipments as shipment
  where shipment.customer_id = p_customer_id and (p_shipment_ids is null or shipment.id = any (p_shipment_ids))
    and shipment.voided_at is null and shipment.accounting_journal_entry_id is not null
    and coalesce(shipment.invoice_currency, shipment.currency) = p_invoice_currency
    and public.shipment_invoice_balance(shipment.id) > 0.005;

  v_worth := public.convert_at_rate(v_amount, p_currency, p_invoice_currency, p_rate);
  if v_worth > v_owed + 0.01 and not (coalesce(p_keep_advance, false) and p_advance_id is null) then
    raise exception 'The payment is more than is owed (% %).', p_invoice_currency, v_owed;
  end if;
  v_left := least(v_worth, v_owed);
  v_received_left := case when v_worth > v_owed + 0.01 then least(v_amount, public.convert_at_rate(v_owed, p_invoice_currency, p_currency, p_rate)) else v_amount end;
  v_amount := v_amount - v_received_left;
  v_day_rate := public.usd_rate_on(p_currency, p_date);

  for v_row in
    select shipment.id, shipment.tracking_number, shipment.invoice_number, round(public.shipment_invoice_balance(shipment.id), 2) as balance
    from public.shipments as shipment
    where shipment.customer_id = p_customer_id and (p_shipment_ids is null or shipment.id = any (p_shipment_ids))
      and shipment.voided_at is null and shipment.accounting_journal_entry_id is not null
      and coalesce(shipment.invoice_currency, shipment.currency) = p_invoice_currency
      and public.shipment_invoice_balance(shipment.id) > 0.005
    order by shipment.created_at, shipment.id
  loop
    exit when v_left <= 0;
    v_part := least(v_row.balance, v_left);
    v_left := v_left - v_part;
    if p_currency = p_invoice_currency and p_advance_id is null then
      v_payment := public.record_payment(v_row.id, v_part, p_currency, p_method, p_date, p_note,
        md5(p_request_id::text || ':' || v_row.id)::uuid, p_account) -> 'payment';
    else
      -- The last invoice takes whatever is left, so nothing is lost to rounding.
      v_received := case when v_left <= 0 then v_received_left else least(v_received_left, public.convert_at_rate(v_part, p_invoice_currency, p_currency, p_rate)) end;
      v_received_left := v_received_left - v_received;
      if p_advance_id is not null then
        v_usd := case when v_received >= public.advance_left(p_advance_id)
          then v_advance.reporting_amount - coalesce((select sum(reporting_amount) from public.payment_records where advance_payment_id = p_advance_id and status = 'POSTED'), 0)
          else round(v_advance.reporting_amount * v_received / v_advance.amount, 2) end;
      elsif p_currency = 'USD' then v_usd := v_received;
      elsif p_invoice_currency = 'USD' then v_usd := v_part;
      else
        if v_day_rate is null then raise exception 'There is no exchange rate for % on or before this date.', p_currency; end if;
        v_usd := round(v_received / v_day_rate, 2);
      end if;
      v_payment := public.post_settlement(case when p_advance_id is null then 'PAYMENT' else 'FROM_ADVANCE' end, p_customer_id, v_row.id,
        v_part, p_invoice_currency, v_received, p_currency, p_rate, v_usd, case when p_advance_id is null then p_account else '2050' end,
        p_method, p_date, p_note, md5(p_request_id::text || ':' || v_row.id)::uuid, p_advance_id, v_actor, v_email);
    end if;
    v_ids := v_ids || (v_payment ->> 'id');
    v_payments := v_payments || (jsonb_build_object('shipmentId', v_row.id, 'trackingNumber', v_row.tracking_number, 'invoiceNumber', v_row.invoice_number,
      'balanceBefore', v_row.balance, 'amount', v_part, 'payment', v_payment)
      || (select jsonb_build_object('shipmentAmountPaid', amount_paid, 'shipmentUpdatedAt', updated_at) from public.shipments where id = v_row.id));
  end loop;

  if v_amount > 0 then
    if v_day_rate is null then raise exception 'There is no exchange rate for % on or before this date.', p_currency; end if;
    v_advance_saved := public.post_settlement('ADVANCE', p_customer_id, null, v_amount, p_currency, v_amount, p_currency, null,
      round(v_amount / v_day_rate, 2), p_account, p_method, p_date, p_note, md5(p_request_id::text || ':advance')::uuid, null, v_actor, v_email);
    v_ids := v_ids || (v_advance_saved ->> 'id');
  end if;

  v_result := jsonb_build_object('customerId', p_customer_id, 'allocations', v_payments, 'advance', v_advance_saved,
    'outstandingAfter', v_owed - least(v_worth, v_owed));
  insert into public.customer_payment_batches (idempotency_key, customer_id, currency, amount, method, payment_date, payment_ids, result, created_by, combined_invoice_id)
  values (p_request_id, p_customer_id, p_currency, round(p_amount, 2), btrim(p_method), p_date, v_ids, v_result, v_email, p_combined_invoice_id);
  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  select 'CUSTOMER_PAYMENT_RECEIVED', 'customer', p_customer_id, v_actor, name,
    jsonb_build_object('amount', round(p_amount, 2), 'currency', p_currency, 'invoice_currency', p_invoice_currency, 'rate', p_rate, 'payments', v_ids, 'from_advance', p_advance_id)
  from public.staff_profiles where id = v_actor;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Correcting the cargo items of an issued invoice
-- ---------------------------------------------------------------------------
create or replace function public.guard_finalized_shipment_items()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare v_shipment_id text; v_allocated numeric(14,3) := 0;
begin
  v_shipment_id := case when tg_op = 'DELETE' then old.shipment_id else new.shipment_id end;
  if coalesce(current_setting('app.shipment_items_change_authorized', true), 'false') <> 'true'
    and exists (select 1 from public.shipments where id = v_shipment_id and invoice_finalized_at is not null) then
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

-- p_items is the whole list as it should be: rows with an id are kept (with a
-- new quantity, unit, name or price), rows without one are added, and saved
-- items that are missing are removed. Everything else, including who may do
-- it, the ledger and the change history, is correct_shipment_invoice()'s work.
create or replace function public.correct_shipment_with_items(
  p_shipment_id text, p_changes jsonb, p_items jsonb, p_reason text, p_expected_revision integer, p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shipment public.shipments%rowtype;
  v_saved public.shipment_invoice_corrections%rowtype;
  v_before jsonb;
  v_item jsonb;
  v_id uuid;
  v_number integer;
  v_list jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  if p_request_id is null then raise exception 'A request ID and correction reason are required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_shipment from public.shipments where id = p_shipment_id for update;
  if v_shipment.id is null then raise exception 'Shipment not found.'; end if;
  select * into v_saved from public.shipment_invoice_corrections where request_id = p_request_id;
  if v_saved.request_id is not null then
    if v_saved.shipment_id is distinct from p_shipment_id then raise exception 'This request ID was already used for a different correction.'; end if;
    return v_saved.result;
  end if;
  if v_shipment.voided_at is not null then raise exception 'A voided shipment cannot be corrected.'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then raise exception 'A shipment needs at least one cargo item.'; end if;
  select coalesce(jsonb_agg(to_jsonb(item) order by sort_order), '[]'::jsonb), max(item_number) into v_before, v_number
  from public.shipment_items as item where shipment_id = p_shipment_id;

  perform set_config('app.shipment_items_change_authorized', 'true', true);
  if exists (
    select 1 from public.item_returns as returned join public.shipment_items as item on item.id = returned.shipment_item_id
    where item.shipment_id = p_shipment_id and not exists (select 1 from jsonb_array_elements(p_items) as wanted where wanted ->> 'id' = item.id::text)
  ) then raise exception 'An item with returned goods cannot be removed.'; end if;
  delete from public.shipment_items as item where shipment_id = p_shipment_id
    and not exists (select 1 from jsonb_array_elements(p_items) as wanted where wanted ->> 'id' = item.id::text);
  for v_item in select * from jsonb_array_elements(p_items) loop
    if not coalesce((v_item ->> 'quantity')::numeric > 0, false) then raise exception 'Every item needs a quantity greater than zero.'; end if;
    if nullif(v_item ->> 'id', '') is not null then
      update public.shipment_items set quantity = (v_item ->> 'quantity')::numeric, unit = coalesce(nullif(v_item ->> 'unit', ''), unit), updated_at = now()
      where id::text = v_item ->> 'id' and shipment_id = p_shipment_id returning id into v_id;
      if v_id is null then raise exception 'Every cargo item must belong to this shipment and have a description.'; end if;
    else
      v_number := coalesce(v_number, 0) + 1;
      insert into public.shipment_items (shipment_id, item_number, description, quantity, unit, sort_order, charge_basis, unit_price, price_currency, unit_price_usd)
      values (p_shipment_id, v_number, btrim(v_item ->> 'description'), (v_item ->> 'quantity')::numeric, coalesce(nullif(v_item ->> 'unit', ''), 'PCS'), v_number - 1,
        case when nullif(v_item ->> 'unitPrice', '') is null then 'MEASUREMENT' else 'PER_ITEM' end,
        nullif(v_item ->> 'unitPrice', '')::numeric, case when nullif(v_item ->> 'unitPrice', '') is null then 'USD' else coalesce(nullif(v_item ->> 'priceCurrency', ''), 'USD') end,
        case when nullif(v_item ->> 'unitPrice', '') is not null then public.item_price_to_usd((v_item ->> 'unitPrice')::numeric, coalesce(nullif(v_item ->> 'priceCurrency', ''), 'USD'),
          case when p_changes ->> 'currency' = 'TZS' then nullif(p_changes ->> 'exchangeRate', '')::numeric else v_shipment.usd_to_tzs_rate_used end,
          case when p_changes ->> 'currency' = 'AED' then nullif(p_changes ->> 'exchangeRate', '')::numeric else v_shipment.usd_to_aed_rate_used end) end)
      returning id into v_id;
    end if;
    v_list := v_list || jsonb_strip_nulls(jsonb_build_object('id', v_id, 'description', v_item ->> 'description', 'unitPrice', nullif(v_item ->> 'unitPrice', '')));
    v_id := null;
  end loop;
  perform set_config('app.shipment_items_change_authorized', 'false', true);

  perform set_config('app.invoice_amend_authorized', 'true', true);
  update public.shipments set pcs = (select greatest(1, round(sum(quantity))) from public.shipment_items where shipment_id = p_shipment_id) where id = p_shipment_id;
  perform set_config('app.invoice_amend_authorized', 'false', true);
  v_result := public.correct_shipment_invoice(p_shipment_id, p_changes || jsonb_build_object('items', v_list), p_reason, p_expected_revision, p_request_id);
  -- The change history must show the items as they were before this change.
  update public.shipment_invoice_corrections
  set before_snapshot = before_snapshot || jsonb_build_object('shipment_items', v_before, 'pcs', v_shipment.pcs)
  where request_id = p_request_id;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Document links made from saved data
-- ---------------------------------------------------------------------------
-- The share keeps the facts printed on the document as they were when it was
-- shared; the public page draws the same PDF the app draws. Only what is
-- printed is kept, never staff notes, costs or who changed a rate.
alter table public.document_shares add column if not exists payload jsonb;
alter table public.document_shares alter column storage_path drop not null;
alter table public.document_shares drop constraint if exists document_shares_content_check;
alter table public.document_shares add constraint document_shares_content_check check (storage_path is not null or payload is not null);

create or replace function public.pick_keys(p_row jsonb, p_keys text[])
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(p_row) where key = any (p_keys)
$$;

create or replace function public.create_live_document_share(
  p_kind text, p_id text, p_from date default null, p_to date default null, p_expires_in_hours integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_shipment constant text[] := array['id','tracking_number','invoice_number','status','shipment_type','cargo_category','service_type','customer_id','origin','destination',
    'destination_city','description','weight_kg','volume_cbm','pcs','shipping_rate','base_rate','other_charges','discount','discount_reason','total_amount','amount_paid','currency',
    'customer_name_snapshot','customer_phone_snapshot','customer_email_snapshot','pricing_unit','applied_rate_usd','base_amount_usd','per_item_amount_usd','usd_to_tzs_rate_used',
    'usd_to_aed_rate_used','selected_exchange_rate','exchange_rate_date','invoice_currency','invoice_amount','invoice_finalized_at','invoice_revision','invoice_amended_at','voided_at','created_at','updated_at'];
  c_item constant text[] := array['id','item_number','description','quantity','unit','sort_order','charge_basis','unit_price','unit_price_usd','price_currency','line_amount_usd'];
  c_payment constant text[] := array['id','receipt_number','kind','customer_id','shipment_id','advance_payment_id','amount','currency','method','date','note','status','exchange_rate',
    'received_amount','received_currency','received_rate','created_at','created_by'];
  c_charge constant text[] := array['id','shipment_id','charge_type','custom_label','charge_direction','amount','currency','charge_date','status','created_at','updated_at'];
  v_actor uuid := (select auth.uid());
  v_name text;
  v_type text;
  v_number text;
  v_shipments text[] := '{}';
  v_customer text;
  v_payment public.payment_records%rowtype;
  v_combined public.combined_invoices%rowtype;
  v_hours integer;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_payload jsonb;
  v_share public.document_shares%rowtype;
begin
  select name into v_name from public.staff_profiles where id = v_actor and active and not must_change_password;
  if v_name is null then raise exception 'An active staff session is required.'; end if;

  if p_kind in ('INVOICE', 'GRN') then
    select array[id], customer_id, case p_kind when 'INVOICE' then coalesce(invoice_number, tracking_number) else tracking_number end
    into v_shipments, v_customer, v_number from public.shipments where id = p_id and voided_at is null;
    v_type := p_kind;
  elsif p_kind = 'RECEIPT' then
    select * into v_payment from public.payment_records where id = p_id;
    v_number := v_payment.receipt_number; v_type := 'PAYMENT_RECEIPT';
    v_shipments := array_remove(array[v_payment.shipment_id], null);
    v_customer := coalesce(v_payment.customer_id, (select customer_id from public.shipments where id = v_payment.shipment_id));
  elsif p_kind = 'COMBINED_INVOICE' then
    select * into v_combined from public.combined_invoices where id::text = p_id and status <> 'CANCELLED';
    v_number := v_combined.invoice_number; v_type := 'INVOICE'; v_customer := v_combined.customer_id; v_shipments := v_combined.shipment_ids;
  elsif p_kind = 'STATEMENT' then
    select customer_code, id into v_number, v_customer from public.customers where id = p_id;
    v_type := 'STATEMENT';
    v_shipments := coalesce((select array_agg(id) from public.shipments where customer_id = p_id and voided_at is null), '{}');
  else raise exception 'Unknown kind of document.';
  end if;
  if v_number is null then raise exception 'The document was not found, or it was cancelled.'; end if;

  select coalesce(p_expires_in_hours, max(document_share_expiry_hours), 72) into v_hours from public.company_settings where id = 'default';
  if v_hours < 1 or v_hours > 720 then raise exception 'A link can last from 1 hour to 30 days.'; end if;

  v_payload := jsonb_build_object(
    'kind', p_kind, 'id', p_id, 'from', p_from, 'to', p_to, 'today', public.business_today(),
    'settings', (select to_jsonb(settings) - array['updated_by','updated_at','created_at','logo_updated_by'] from public.company_settings as settings where id = 'default'),
    'customer', (select public.pick_keys(to_jsonb(customer), array['id','customer_code','name','company','phone','email','address','city','created_at','updated_at']) from public.customers as customer where id = v_customer),
    'shipments', (select coalesce(jsonb_agg(public.pick_keys(to_jsonb(shipment), c_shipment) || jsonb_build_object('shipment_items', (
        select coalesce(jsonb_agg(public.pick_keys(to_jsonb(item), c_item) order by item.sort_order), '[]'::jsonb) from public.shipment_items as item where item.shipment_id = shipment.id))
        order by shipment.created_at, shipment.id), '[]'::jsonb) from public.shipments as shipment where shipment.id = any (v_shipments)),
    'payments', (select coalesce(jsonb_agg(public.pick_keys(to_jsonb(payment), c_payment) order by payment.date, payment.created_at), '[]'::jsonb) from public.payment_records as payment
        where payment.shipment_id = any (v_shipments) or payment.id = v_payment.id or (p_kind = 'STATEMENT' and payment.customer_id = v_customer and payment.kind = 'ADVANCE')),
    'charges', (select coalesce(jsonb_agg(public.pick_keys(to_jsonb(charge), c_charge) order by charge.charge_date, charge.created_at), '[]'::jsonb) from public.cargo_extra_charges as charge
        where charge.shipment_id = any (v_shipments) and charge.status = 'ACTIVE' and charge.charge_direction = 'billable_to_customer'),
    'combined', case when v_combined.id is not null then to_jsonb(v_combined) - 'idempotency_key' end
  );

  insert into public.document_shares (token_hash, document_type, document_number, file_name, storage_path, payload, shipment_id, payment_id, customer_id, channel,
    expires_at, created_by, created_by_name)
  values (public.document_share_token_hash(v_token), v_type, v_number,
    regexp_replace(initcap(replace(p_kind, '_', '-')) || '-' || v_number, '[^0-9A-Za-z_-]+', '-', 'g') || '.pdf', null, v_payload,
    case when p_kind <> 'STATEMENT' and cardinality(v_shipments) = 1 then v_shipments[1] end, v_payment.id, v_customer, 'LINK',
    now() + make_interval(hours => v_hours), v_actor, v_name) returning * into v_share;
  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values ('DOCUMENT_SHARED', 'document_share', v_share.id::text, v_actor, v_name, jsonb_strip_nulls(jsonb_build_object(
    'document_type', v_type, 'document_number', v_number, 'channel', 'LINK', 'shipment_id', v_share.shipment_id, 'payment_id', v_share.payment_id, 'expires_at', v_share.expires_at)));
  return jsonb_build_object('id', v_share.id, 'token', v_token, 'expires_at', v_share.expires_at, 'type', v_type, 'number', v_number);
end;
$$;
create or replace function public.open_document_share(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_share public.document_shares%rowtype;
  v_company text;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
  end if;
  select * into v_share
  from public.document_shares
  where token_hash = public.document_share_token_hash(p_token)
  for update;
  if v_share.id is null then
    return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
  end if;
  if v_share.revoked_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'REVOKED');
  end if;
  if v_share.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'EXPIRED');
  end if;

  update public.document_shares
  set access_count = access_count + 1, last_accessed_at = now()
  where id = v_share.id;

  insert into public.business_audit_log (action, entity_type, entity_id, actor_name, details)
  values ('DOCUMENT_SHARE_OPENED', 'document_share', v_share.id::text, 'Shared link',
    jsonb_build_object('document_number', v_share.document_number, 'access_count', v_share.access_count + 1));

  select company_name into v_company from public.company_settings where id = 'default';

  return jsonb_build_object(
    'ok', true,
    'storage_path', v_share.storage_path,
    'payload', v_share.payload,
    'file_name', v_share.file_name,
    'document_number', v_share.document_number,
    'document_type', v_share.document_type,
    'expires_at', v_share.expires_at,
    'company_name', v_company
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Reports as tables
-- ---------------------------------------------------------------------------
-- The same figures as the Reports screens. Security invoker: each table's own
-- policies decide what the signed-in person may read.
create or replace function public.report_money(p_amount numeric, p_currency text)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_currency || ' ' || to_char(coalesce(p_amount, 0), case when p_currency = 'TZS' then 'FM999,999,999,999,990' else 'FM999,999,999,999,990.00' end)
$$;

create or replace function public.report_section(p_title text, p_headers text[], p_rows jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$ select jsonb_build_object('title', p_title, 'headers', to_jsonb(p_headers), 'rows', coalesce(p_rows, '[]'::jsonb)) $$;

/* Posted book lines in one currency, each at the rate of its own day. */
create or replace function public.report_book_lines(p_from date, p_to date, p_currency text)
returns table (code text, name text, account_type text, entry_id uuid, reference_type text, debit numeric, credit numeric, has_rate boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select account.code, account.name, account.account_type, entry.id, entry.reference_type,
    round(line.debit * rate.value, 2), round(line.credit * rate.value, 2), rate.value is not null
  from public.journal_lines as line
  join public.journal_entries as entry on entry.id = line.journal_entry_id and entry.status = 'POSTED'
  join public.accounting_accounts as account on account.id = line.account_id
  left join lateral (
    select case when p_currency = 'USD' then 1 else (
      select case p_currency when 'TZS' then fx.usd_to_tzs else fx.usd_to_aed end from public.exchange_rates as fx
      where fx.base_currency = 'USD' and fx.rate_date <= entry.entry_date
        and (fx.rate_date = entry.entry_date or (select exchange_rate_policy from public.company_settings where id = 'default') = 'LATEST_APPROVED')
      order by fx.rate_date desc limit 1) end as value
  ) as rate on true
  where (p_from is null or entry.entry_date >= p_from) and (p_to is null or entry.entry_date <= p_to)
$$;

/* Everything billed to and paid by customers, as on the customer ledger. */
create or replace function public.report_ledger(p_customer_id text, p_to date)
returns table (customer_id text, entry_date date, kind integer, reference text, shipment text, details text, currency text, debit numeric, credit numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  with live as (select * from public.shipments where voided_at is null and (p_customer_id is null or shipments.customer_id = p_customer_id)),
  paid as (
    select payment.*, coalesce(payment.customer_id, live.customer_id) as owner, live.tracking_number, live.invoice_number
    from public.payment_records as payment left join live on live.id = payment.shipment_id
    where payment.status = 'POSTED' and (live.id is not null or payment.kind = 'ADVANCE') and (p_customer_id is null or coalesce(payment.customer_id, live.customer_id) = p_customer_id)
  )
  select * from (
    select live.customer_id, left(live.created_at, 10)::date as entry_date, 0, coalesce(live.invoice_number, live.tracking_number), live.tracking_number, 'Shipping invoice',
      coalesce(live.invoice_currency, live.currency), round(coalesce(live.invoice_amount, live.total_amount), 2), 0::numeric from live
    union all
    select live.customer_id, charge.charge_date, 1, coalesce(live.invoice_number, live.tracking_number), live.tracking_number, coalesce(charge.custom_label, initcap(replace(charge.charge_type, '_', ' '))),
      charge.currency, charge.amount, 0 from public.cargo_extra_charges as charge join live on live.id = charge.shipment_id
      where charge.status = 'ACTIVE' and charge.charge_direction = 'billable_to_customer'
    union all
    select owner, paid.date::date, 2, receipt_number, tracking_number, case kind when 'ADVANCE' then 'Advance received (' || method || ')' when 'FROM_ADVANCE' then 'Paid from advance' else 'Payment received (' || method || ')' end,
      paid.currency, 0, amount from paid
    union all
    select owner, paid.date::date, 2, receipt_number, null, 'Advance used on ' || coalesce(invoice_number, tracking_number), received_currency, received_amount, 0 from paid where kind = 'FROM_ADVANCE'
  ) as entries (customer_id, entry_date, kind, reference, shipment, details, currency, debit, credit)
  where p_to is null or entries.entry_date <= p_to
$$;

create or replace function public.assistant_report(
  p_report text, p_from date default null, p_to date default null, p_currency text default 'USD', p_group text default 'month', p_customer_id text default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  c text := p_currency;
  v_today date := public.business_today()::date;
  v_to date := coalesce(p_to, v_today);
  v_zone text;
  v_out jsonb := '[]'::jsonb;
  v_rows jsonb;
  v_missing integer := 0;
  v_revenue numeric; v_expense numeric; v_asset numeric; v_liability numeric; v_equity numeric; v_profit numeric;
  v_receipts numeric; v_income numeric; v_spent numeric;
begin
  if not public.is_active_staff() then raise exception 'An active staff session is required.'; end if;
  if c not in ('USD','TZS','AED') then raise exception 'Unsupported currency.'; end if;

  if p_report in ('profit_and_loss', 'balance_sheet', 'cash_flow', 'trial_balance') then
    select count(distinct entry_id) into v_missing from public.report_book_lines(case when p_report in ('balance_sheet') then null else p_from end, v_to, c) where not has_rate;
  end if;

  if p_report = 'profit_and_loss' then
    select coalesce(sum(credit - debit) filter (where account_type = 'REVENUE'), 0), coalesce(sum(debit - credit) filter (where account_type = 'EXPENSE'), 0)
    into v_revenue, v_expense from public.report_book_lines(p_from, v_to, c) where has_rate;
    select jsonb_agg(jsonb_build_array(name, public.report_money(total, c)) order by code) into v_rows from (
      select code, name, sum(credit - debit) as total from public.report_book_lines(p_from, v_to, c) where account_type = 'REVENUE' and has_rate group by code, name) as sums where total <> 0;
    v_out := v_out || public.report_section('Income', array['Account','Amount'], coalesce(v_rows, '[]') || jsonb_build_array(jsonb_build_array('Total income', public.report_money(v_revenue, c))));
    select jsonb_agg(jsonb_build_array(name, public.report_money(total, c)) order by code) into v_rows from (
      select code, name, sum(debit - credit) as total from public.report_book_lines(p_from, v_to, c) where account_type = 'EXPENSE' and has_rate group by code, name) as sums where total <> 0;
    v_out := v_out || public.report_section('Expenses', array['Account','Amount'], coalesce(v_rows, '[]') || jsonb_build_array(
      jsonb_build_array('Total expenses', public.report_money(v_expense, c)), jsonb_build_array('Net profit', public.report_money(v_revenue - v_expense, c))));

  elsif p_report = 'balance_sheet' then
    select coalesce(sum(debit - credit) filter (where account_type = 'ASSET'), 0), coalesce(sum(credit - debit) filter (where account_type = 'LIABILITY'), 0),
      coalesce(sum(credit - debit) filter (where account_type = 'EQUITY'), 0), coalesce(sum(credit - debit) filter (where account_type in ('REVENUE','EXPENSE')), 0)
    into v_asset, v_liability, v_equity, v_profit from public.report_book_lines(null, v_to, c) where has_rate;
    select jsonb_agg(jsonb_build_array(kind, name, public.report_money(total, c)) order by code) into v_rows from (
      select code, name, initcap(account_type) as kind, sum(case when account_type = 'ASSET' then debit - credit else credit - debit end) as total
      from public.report_book_lines(null, v_to, c) where account_type in ('ASSET','LIABILITY','EQUITY') and has_rate group by code, name, account_type) as sums where total <> 0;
    v_out := v_out || public.report_section('Balance sheet', array['Kind','Account','Amount'], coalesce(v_rows, '[]') || jsonb_build_array(
      jsonb_build_array('Equity', 'Profit so far', public.report_money(v_profit, c)), jsonb_build_array('Total', 'Assets', public.report_money(v_asset, c)),
      jsonb_build_array('Total', 'Liabilities and equity', public.report_money(v_liability + v_equity + v_profit, c))));

  elsif p_report = 'trial_balance' then
    select jsonb_agg(jsonb_build_array(code, name, public.report_money(debit, c), public.report_money(credit, c), public.report_money(debit - credit, c)) order by code) into v_rows from (
      select code, name, sum(debit) as debit, sum(credit) as credit from public.report_book_lines(p_from, v_to, c) where has_rate group by code, name) as sums;
    v_out := v_out || public.report_section('Trial balance', array['Code','Account','Debit','Credit','Balance'], v_rows);

  elsif p_report = 'cash_flow' then
    -- A direct entry counts only when its other side is income or an expense.
    with lines as (select * from public.report_book_lines(p_from, v_to, c) where has_rate),
    moves as (
      select debit - credit as amount, reference_type, (select max(other.account_type) from lines as other
        where other.entry_id = lines.entry_id and other.account_type in ('REVENUE','EXPENSE')) as other_side
      from lines where code in ('1000','1010'))
    select coalesce(sum(amount) filter (where reference_type = 'PAYMENT'), 0),
      coalesce(sum(amount) filter (where reference_type = 'OTHER_INCOME' or (reference_type = 'MANUAL' and other_side = 'REVENUE')), 0),
      coalesce(-sum(amount) filter (where reference_type in ('EXPENSE','EXTRA_CHARGE') or (reference_type = 'MANUAL' and other_side = 'EXPENSE')), 0)
    into v_receipts, v_income, v_spent from moves;
    v_out := v_out || public.report_section('Cash flow', array['Item','Amount'], jsonb_build_array(
      jsonb_build_array('Received from customers', public.report_money(v_receipts, c)), jsonb_build_array('Other income received', public.report_money(v_income, c)),
      jsonb_build_array('Expenses paid', public.report_money(v_spent, c)), jsonb_build_array('Net cash from operations', public.report_money(v_receipts + v_income - v_spent, c))));

  elsif p_report = 'receivables' then
    with open as (
      select shipment.tracking_number, shipment.invoice_number, coalesce(nullif(customer.company, ''), customer.name, shipment.customer_name_snapshot) as customer,
        left(shipment.created_at, 10)::date as day, coalesce(shipment.invoice_currency, shipment.currency) as currency, round(coalesce(shipment.invoice_amount, shipment.total_amount, 0)
          + coalesce((select sum(charge.amount) from public.cargo_extra_charges as charge where charge.shipment_id = shipment.id and charge.status = 'ACTIVE' and charge.charge_direction = 'billable_to_customer'), 0)
          - coalesce((select sum(payment.amount) from public.payment_records as payment where payment.shipment_id = shipment.id and payment.status = 'POSTED'), 0), 2) as balance
      from public.shipments as shipment left join public.customers as customer on customer.id = shipment.customer_id
      where shipment.voided_at is null and (p_customer_id is null or shipment.customer_id = p_customer_id))
    select jsonb_build_array(
      public.report_section('How long balances have been unpaid', array['Currency','0-30 days','31-60 days','61-90 days','90+ days','Total'], (
        select jsonb_agg(jsonb_build_array(currency, public.report_money(a, currency), public.report_money(b, currency), public.report_money(d, currency), public.report_money(e, currency), public.report_money(total, currency)) order by currency)
        from (select currency, sum(balance) filter (where v_today - day <= 30) as a, sum(balance) filter (where v_today - day between 31 and 60) as b,
          sum(balance) filter (where v_today - day between 61 and 90) as d, sum(balance) filter (where v_today - day > 90) as e, sum(balance) as total from open where balance > 0.005 group by currency) as aged)),
      public.report_section('Unpaid invoices', array['Date','Invoice','Shipment','Customer','Days','Balance'], (
        select jsonb_agg(jsonb_build_array(day, invoice_number, tracking_number, customer, greatest(0, v_today - day), public.report_money(balance, currency)) order by day, tracking_number) from open where balance > 0.005)))
    into v_out;

  elsif p_report = 'customer_ledger' then
    if p_customer_id is null then raise exception 'Say which customer.'; end if;
    select coalesce(jsonb_agg(public.report_section('Ledger in ' || currency, array['Date','Reference','Shipment','Description','Billed','Paid','Balance'],
      jsonb_build_array(jsonb_build_array(p_from, '', '', 'Balance brought forward', '', '', public.report_money(opening, currency))) || coalesce(entries, '[]'::jsonb)
      || jsonb_build_array(jsonb_build_array(v_to, '', '', 'Closing balance', '', '', public.report_money(closing, currency)))) order by currency), '[]'::jsonb) into v_out
    from (
      select currency, coalesce(sum(debit - credit) filter (where entry_date < p_from), 0) as opening, sum(debit - credit) as closing,
        jsonb_agg(jsonb_build_array(entry_date, reference, shipment, details, case when debit > 0 then public.report_money(debit, currency) else '' end,
          case when credit > 0 then public.report_money(credit, currency) else '' end, public.report_money(running, currency)) order by entry_date, kind, reference, debit) filter (where p_from is null or entry_date >= p_from) as entries
      from (select *, sum(debit - credit) over (partition by currency order by entry_date, kind, reference, debit rows unbounded preceding) as running from public.report_ledger(p_customer_id, v_to)) as ledger
      group by currency) as ledgers;

  elsif p_report = 'customer_balances' then
    select jsonb_agg(jsonb_build_array(name, customer_code, currency, public.report_money(opening, currency), public.report_money(billed, currency), public.report_money(paid, currency), public.report_money(closing, currency)) order by name, currency)
    into v_rows from (
      select coalesce(nullif(customer.company, ''), customer.name) as name, customer.customer_code, ledger.currency,
        coalesce(sum(debit - credit) filter (where entry_date < p_from), 0) as opening, coalesce(sum(debit) filter (where kind < 2 and (p_from is null or entry_date >= p_from)), 0) as billed,
        coalesce(sum(credit - debit) filter (where kind = 2 and (p_from is null or entry_date >= p_from)), 0) as paid, sum(debit - credit) as closing
      from public.report_ledger(p_customer_id, v_to) as ledger join public.customers as customer on customer.id = ledger.customer_id
      group by customer.id, ledger.currency) as balances;
    v_out := v_out || public.report_section('All customers', array['Customer','Number','Currency','Opening balance','Billed','Paid','Closing balance'], v_rows);

  elsif p_report in ('cargo_moved', 'cargo_by_customer', 'cargo_by_destination', 'cargo_in_hand') then
    select coalesce(nullif(btrim(document_number_timezone), ''), 'Asia/Dubai') into v_zone from public.company_settings where id = 'default';
    if p_group not in ('day','week','month') then raise exception 'Group by day, week or month.'; end if;
    if p_report = 'cargo_moved' then
      -- A step counts from the first time the cargo reached it and never went back.
      with steps as (
        select shipment.id, shipment.weight_kg, shipment.volume_cbm, step.name, step.place, case step.name when 'received' then left(shipment.created_at, 10)::date else (
          select coalesce(
            (min(event.changed_at) filter (where event.changed_at > coalesce((select max(back.changed_at) from public.shipment_status_history as back
              where back.shipment_id = shipment.id and back.event_type = 'STATUS' and public.shipment_status_rank(back.new_status) < public.shipment_status_rank(step.status)), '-infinity')) at time zone v_zone)::date,
            (coalesce(case when step.name = 'shipped' then shipment.dispatched_at end, case when step.name in ('shipped','arrived') then shipment.arrived_at end, shipment.delivered_at) at time zone v_zone)::date)
          from public.shipment_status_history as event where event.shipment_id = shipment.id and event.event_type = 'STATUS') end as day
        from public.shipments as shipment
        cross join (values ('received', 'CREATED', 1), ('shipped', 'DISPATCHED', 2), ('arrived', 'ARRIVED', 3), ('delivered', 'DELIVERED', 4)) as step (name, status, place)
        where shipment.voided_at is null and (p_customer_id is null or shipment.customer_id = p_customer_id)
          and public.shipment_status_rank(shipment.status) >= public.shipment_status_rank(step.status)),
      counted as (select *, date_trunc(p_group, day)::date as period from steps where day is not null and (p_from is null or day >= p_from) and day <= v_to)
      select jsonb_agg(jsonb_build_array(coalesce(period::text, 'Total'), place_name, shipments, kg, cbm) order by period nulls last, place) into v_rows from (
        select period, initcap(name) as place_name, place, count(*) as shipments, round(sum(weight_kg), 2) as kg, round(sum(volume_cbm), 4) as cbm
        from counted group by grouping sets ((period, name, place), (name, place))) as totals;
      v_out := v_out || public.report_section('Cargo moved (each step on its own date)', array['From (' || p_group || ')','Step','Shipments','Kg','CBM'], v_rows);
    else
      select jsonb_agg(jsonb_build_array(label, shipments, pieces, kg, cbm, oldest) order by kg desc, label) into v_rows from (
        select case p_report when 'cargo_by_customer' then coalesce(nullif(customer.company, ''), customer.name, shipment.customer_name_snapshot, '-')
            when 'cargo_by_destination' then initcap(coalesce(nullif(btrim(shipment.destination_city), ''), '-')) else public.shipment_status_label(shipment.status) end as label,
          count(*) as shipments, sum(shipment.pcs) as pieces, round(sum(shipment.weight_kg), 2) as kg, round(sum(shipment.volume_cbm), 4) as cbm, max(v_today - left(shipment.created_at, 10)::date) as oldest
        from public.shipments as shipment left join public.customers as customer on customer.id = shipment.customer_id
        where shipment.voided_at is null and (p_customer_id is null or shipment.customer_id = p_customer_id)
          and case when p_report = 'cargo_in_hand' then shipment.status <> 'DELIVERED' else (p_from is null or left(shipment.created_at, 10)::date >= p_from) and left(shipment.created_at, 10)::date <= v_to end
        group by 1) as totals;
      v_out := v_out || public.report_section(case p_report when 'cargo_by_customer' then 'Cargo received, by customer' when 'cargo_by_destination' then 'Cargo received, by destination' else 'Cargo not delivered yet, by status' end,
        array[case p_report when 'cargo_by_customer' then 'Customer' when 'cargo_by_destination' then 'Destination' else 'Status' end,'Shipments','Pieces','Kg','CBM','Oldest (days)'], v_rows);
    end if;
  else raise exception 'Unknown report.';
  end if;
  return jsonb_strip_nulls(jsonb_build_object('report', p_report, 'from', p_from, 'to', v_to, 'sections', v_out,
    'note', case when v_missing > 0 then v_missing || ' entries are left out because their day has no exchange rate.' end));
end;
$$;

-- ---------------------------------------------------------------------------
-- Saving through ChatGPT or Claude
-- ---------------------------------------------------------------------------
-- One entry. Security invoker: table policies apply here, and each business
-- function makes its own role checks. No table or function names are taken as input.
create or replace function public.run_assistant_entry(p_request_id uuid, p_tool text, p_args jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  a jsonb := coalesce(p_args, '{}'::jsonb);
  v jsonb;
  v_one jsonb;
  v_part jsonb;
  v_advance text;
  v_id text;
begin
  case p_tool
  when 'add_customer' then
    insert into public.customers (id, name, company, phone, email, address, city, notes, created_at, updated_at)
    values ((floor(extract(epoch from clock_timestamp()) * 1000))::bigint::text || '-' || substr(md5(p_request_id::text), 1, 7),
      a ->> 'name', a ->> 'company', a ->> 'phone', a ->> 'email', a ->> 'address', a ->> 'city', a ->> 'notes',
      public.business_today(), public.business_today())
    returning jsonb_build_object('customer', name, 'customer_number', customer_code, 'id', id) into v;
  when 'update_customer' then
    update public.customers as customer set
      name = coalesce(a -> 'patch' ->> 'name', customer.name), company = coalesce(a -> 'patch' ->> 'company', customer.company),
      phone = coalesce(a -> 'patch' ->> 'phone', customer.phone), email = coalesce(a -> 'patch' ->> 'email', customer.email),
      address = coalesce(a -> 'patch' ->> 'address', customer.address), city = coalesce(a -> 'patch' ->> 'city', customer.city),
      notes = coalesce(a -> 'patch' ->> 'notes', customer.notes), updated_at = public.business_today()
    where customer.id = a ->> 'customerId'
    returning jsonb_build_object('customer', customer.name, 'customer_number', customer.customer_code) into v;
    if v is null then raise exception 'Customer not found.'; end if;
  when 'create_shipment' then
    if jsonb_array_length(coalesce(a -> 'charges', '[]'::jsonb)) > 0 then
      v := public.create_shipment_with_charges(p_request_id, a -> 'shipment', a -> 'items', a -> 'charges');
    else
      v := public.create_shipment(p_request_id, a -> 'shipment', a -> 'items', true);
    end if;
    v := jsonb_build_object('shipment', v -> 'shipment' ->> 'tracking_number', 'invoice', v -> 'shipment' ->> 'invoice_number', 'id', v -> 'shipment' ->> 'id');
  when 'add_invoice_charges' then
    v := public.add_invoice_charges(a ->> 'shipmentId', a -> 'charges');
    v := jsonb_build_object('charges_added', jsonb_array_length(v));
  when 'record_payment' then
    if a ->> 'shipmentId' is not null then
      v := public.record_payment(a ->> 'shipmentId', (a ->> 'amount')::numeric, a ->> 'currency', a ->> 'method',
        (a ->> 'date')::date, a ->> 'note', p_request_id, a ->> 'account');
      v := jsonb_build_object('receipts', jsonb_build_array(v -> 'payment' ->> 'receipt_number'));
    else
      v := public.record_customer_payment(a ->> 'customerId', (a ->> 'amount')::numeric, a ->> 'currency', a ->> 'method',
        (a ->> 'date')::date, a ->> 'note', p_request_id, a ->> 'account');
      v := jsonb_build_object('receipts', (select jsonb_agg(part -> 'payment' ->> 'receipt_number') from jsonb_array_elements(v -> 'allocations') as part));
    end if;
  when 'record_expense' then
    v := public.record_expense(p_request_id, (a ->> 'date')::date, a ->> 'category', a ->> 'description', (a ->> 'amount')::numeric,
      a ->> 'currency', a ->> 'expenseAccount', a ->> 'method', a ->> 'account', a ->> 'payee', a ->> 'reference', a ->> 'shipmentId', a ->> 'notes');
    v := jsonb_build_object('expense', coalesce(v -> 'expense' ->> 'expense_number', v -> 'expense' ->> 'id'));
  when 'post_account_entry' then
    select jsonb_build_object('entry', entry.entry_number) into v
    from public.post_account_entry(a ->> 'debit', a ->> 'credit', (a ->> 'amount')::numeric, a ->> 'currency',
      (a ->> 'date')::date, a ->> 'details', p_request_id) as entry;
  when 'update_shipment_status' then
    for v_id in select value from jsonb_array_elements_text(a -> 'shipmentIds') loop
      perform public.transition_shipment_status_confirmed(
        p_shipment_id => v_id, p_new_status => a ->> 'status', p_location => a ->> 'location',
        p_public_note => a ->> 'publicNote', p_internal_note => a ->> 'internalNote',
        p_customs_type => case when a ->> 'status' = 'IN_CUSTOMS' then
          (select case shipment_type when 'Sea Cargo' then 'SEA_PORT' else 'AIRPORT' end from public.shipments where id = v_id) end,
        p_correction_reason => a ->> 'reason', p_recipient_name => a ->> 'recipientName', p_recipient_phone => a ->> 'recipientPhone',
        p_delivered_at => case when a ->> 'status' = 'DELIVERED' then now() end);
    end loop;
    v := jsonb_build_object('status', a ->> 'status', 'shipments_changed', jsonb_array_length(a -> 'shipmentIds'));
  when 'set_exchange_rate' then
    insert into public.exchange_rates (rate_date, base_currency, usd_to_tzs, usd_to_aed, source, created_by, updated_by)
    values ((a ->> 'date')::date, 'USD', (a ->> 'usdToTzs')::numeric, (a ->> 'usdToAed')::numeric, 'MANUAL', (select auth.uid()), (select auth.uid()))
    on conflict (rate_date, base_currency) do update
      set usd_to_tzs = excluded.usd_to_tzs, usd_to_aed = excluded.usd_to_aed, source = 'MANUAL',
          updated_by = excluded.updated_by, updated_at = now();
    v := jsonb_build_object('rate_date', a ->> 'date');
  when 'correct_shipment' then
    if jsonb_typeof(a -> 'changes') = 'object' then
      if jsonb_typeof(a -> 'items') = 'array' then
        v := public.correct_shipment_with_items(a ->> 'shipmentId', a -> 'changes', a -> 'items', a ->> 'reason', (a ->> 'revision')::integer, p_request_id);
      else
        v := public.correct_shipment_invoice(a ->> 'shipmentId', a -> 'changes', a ->> 'reason', (a ->> 'revision')::integer, p_request_id);
      end if;
    end if;
    if a ->> 'date' is not null then
      v := public.change_shipment_date(a ->> 'shipmentId', a ->> 'date', a ->> 'reason', md5(p_request_id::text || ':date')::uuid);
    end if;
    select jsonb_build_object('shipment', tracking_number, 'invoice', invoice_number, 'revision', invoice_revision) into v from public.shipments where id = a ->> 'shipmentId';
  when 'correct_invoice_charge' then
    if (a ->> 'remove')::boolean then
      perform public.delete_cargo_extra_charge((a ->> 'chargeId')::uuid, a ->> 'reason');
    else
      perform public.update_cargo_extra_charge((a ->> 'chargeId')::uuid, a ->> 'type', a ->> 'label', a ->> 'direction', (a ->> 'amount')::numeric, a ->> 'currency',
        (a ->> 'date')::date, a ->> 'note', a ->> 'method', a ->> 'reason');
    end if;
    v := jsonb_build_object('charge', a ->> 'label');
  when 'receive_payment' then
    -- One part for money received; one for each advance that is used.
    v := '[]'::jsonb;
    v_advance := null;
    for v_part in select value from jsonb_array_elements(a -> 'parts') loop
      v_one := public.receive_payment(a ->> 'customerId', case when jsonb_typeof(a -> 'shipmentIds') = 'array' then array(select jsonb_array_elements_text(a -> 'shipmentIds')) end,
        a ->> 'invoiceCurrency', (v_part ->> 'amount')::numeric, a ->> 'currency', (a ->> 'rate')::numeric, (a ->> 'keepAdvance')::boolean, a ->> 'method',
        (a ->> 'date')::date, a ->> 'note', case when v_part ->> 'advanceId' is null then p_request_id else md5(p_request_id::text || ':' || (v_part ->> 'advanceId'))::uuid end,
        coalesce(a ->> 'account', '1010'), v_part ->> 'advanceId', (a ->> 'combinedInvoiceId')::uuid);
      v := v || coalesce((select jsonb_agg(line -> 'payment' ->> 'receipt_number') from jsonb_array_elements(v_one -> 'allocations') as line), '[]'::jsonb);
      if jsonb_typeof(v_one -> 'advance') = 'object' then
        v_advance := v_one -> 'advance' ->> 'receipt_number';
        v := v || jsonb_build_array(v_advance);
      end if;
    end loop;
    v := jsonb_build_object('receipts', v, 'advance', v_advance);
  when 'refund_payment' then
    for v_id in select value from jsonb_array_elements_text(a -> 'paymentIds') loop
      perform public.refund_payment(v_id, a ->> 'reason', a ->> 'method');
    end loop;
    v := jsonb_build_object('refunded', a -> 'receipts');
  when 'cancel_entry' then
    -- Only money records typed by mistake. Invoices follow their shipment.
    if not exists (select 1 from public.journal_entries where id = (a ->> 'entryId')::uuid and status = 'POSTED' and reference_type in ('EXPENSE','OTHER_INCOME','MANUAL')) then
      raise exception 'Only a posted expense or account entry can be cancelled here.';
    end if;
    select jsonb_build_object('cancelled', a ->> 'number', 'reversal', entry_number) into v from public.void_accounting_entry((a ->> 'entryId')::uuid, a ->> 'reason');
  when 'create_combined_invoice' then
    v := public.create_combined_invoice(a ->> 'customerId', a ->> 'currency', case when jsonb_typeof(a -> 'shipmentIds') = 'array' then array(select jsonb_array_elements_text(a -> 'shipmentIds')) end,
      (a ->> 'date')::date, (a ->> 'dueDate')::date, a ->> 'note', p_request_id);
    v := jsonb_build_object('invoice', v ->> 'invoice_number', 'total_due', v -> 'total_due');
  when 'cancel_combined_invoice' then
    v := jsonb_build_object('invoice', public.cancel_combined_invoice((a ->> 'id')::uuid, a ->> 'reason') ->> 'invoice_number');
  else
    raise exception 'Unsupported entry.';
  end case;
  return v;
end;
$$;

create or replace function public.save_through_assistant(p_request_id uuid, p_tool text, p_summary text, p_args jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_saved public.assistant_entries%rowtype;
  v jsonb;
  v_args text;
  v_one jsonb;
  v_entry jsonb;
  v_place bigint;
begin
  if p_request_id is null or nullif(btrim(p_summary), '') is null then raise exception 'A request id and a summary are required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('assistant:' || p_request_id::text, 0));
  select * into v_saved from public.assistant_entries where request_id = p_request_id;
  if v_saved.request_id is not null then
    return jsonb_build_object('replayed', true, 'summary', v_saved.summary, 'result', v_saved.result);
  end if;

  if p_tool = 'save_entries' then
    if jsonb_typeof(p_args -> 'entries') is distinct from 'array' or jsonb_array_length(p_args -> 'entries') not between 1 and 50 then
      raise exception 'Between 1 and 50 entries can be saved together.';
    end if;
    v := '[]'::jsonb;
    -- A customer or shipment added here is known to later entries by a marker
    -- until it has an id.
    v_args := (p_args -> 'entries')::text;
    for v_place in 0 .. jsonb_array_length(p_args -> 'entries') - 1 loop
      v_entry := v_args::jsonb -> v_place::integer;
      begin
        v_one := public.run_assistant_entry(md5(p_request_id::text || ':' || v_place)::uuid, v_entry ->> 'tool', v_entry -> 'args');
      exception when raise_exception or check_violation or unique_violation or foreign_key_violation or not_null_violation then
        raise exception 'Nothing was saved. Entry % failed: %', v_place + 1, sqlerrm;
      end;
      if v_one ->> 'id' is not null and v_entry ->> 'marker' ~ '^new:[0-9a-f-]{36}$' then v_args := replace(v_args, v_entry ->> 'marker', v_one ->> 'id'); end if;
      v := v || jsonb_build_array(v_one);
    end loop;
    v := jsonb_build_object('entries', v);
  else
    v := public.run_assistant_entry(p_request_id, p_tool, p_args);
  end if;

  perform public.log_assistant_entry(p_request_id, p_tool, p_summary, v);
  return jsonb_build_object('replayed', false, 'summary', p_summary, 'result', v);
end;
$$;

revoke all on function public.guard_used_advance(), public.pick_keys(jsonb, text[]), public.usd_rate_on(text, date),
  public.post_settlement(text, text, text, numeric, text, numeric, text, numeric, numeric, text, text, date, text, uuid, text, uuid, text) from public, anon, authenticated;
revoke all on function public.advance_left(text), public.convert_at_rate(numeric, text, text, numeric),
  public.receive_payment(text, text[], text, numeric, text, numeric, boolean, text, date, text, uuid, text, text, uuid),
  public.correct_shipment_with_items(text, jsonb, jsonb, text, integer, uuid), public.create_live_document_share(text, text, date, date, integer),
  public.report_money(numeric, text), public.report_section(text, text[], jsonb), public.report_book_lines(date, date, text), public.report_ledger(text, date),
  public.assistant_report(text, date, date, text, text, text), public.run_assistant_entry(uuid, text, jsonb) from public, anon;
grant execute on function public.advance_left(text), public.convert_at_rate(numeric, text, text, numeric),
  public.receive_payment(text, text[], text, numeric, text, numeric, boolean, text, date, text, uuid, text, text, uuid),
  public.correct_shipment_with_items(text, jsonb, jsonb, text, integer, uuid), public.create_live_document_share(text, text, date, date, integer),
  public.report_money(numeric, text), public.report_section(text, text[], jsonb), public.report_book_lines(date, date, text), public.report_ledger(text, date),
  public.assistant_report(text, date, date, text, text, text), public.run_assistant_entry(uuid, text, jsonb) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261230180000', 'assistant_full_work') on conflict (version) do nothing;

commit;
