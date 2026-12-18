-- Combined (merged) customer invoices.
--
-- A customer with several unpaid shipments can be given ONE invoice for the
-- whole debt. create_combined_invoice() takes a customer's unpaid, posted
-- invoices in one currency (all of them, or the ones picked), snapshots what
-- each one still owes, and issues a combined invoice with its own number,
-- e.g. KML-INV-C-20261218-0001 (the invoice prefix from settings + "-C").
--
-- The shipment invoices stay the accounting records: a combined invoice adds
-- no journal entries and changes no balances. Paying it goes through
-- record_combined_invoice_payment(), which spreads the money over the
-- shipments on it, oldest first, with record_payment() (one receipt each).
--
-- Issuing a new combined invoice that covers a shipment already on an active
-- one marks the older invoice REPLACED, so each shipment is on at most one
-- active combined invoice. A combined invoice can also be cancelled.

set lock_timeout = '5s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. Numbering: a new counter type
-- ---------------------------------------------------------------------------
alter table public.document_number_counters
  drop constraint if exists document_number_counters_doc_type_check;
alter table public.document_number_counters
  add constraint document_number_counters_doc_type_check
  check (doc_type in ('SHIPMENT','RECEIPT','PACKING_LIST','GRN','CUSTOMER','COMBINED_INVOICE'));

-- ---------------------------------------------------------------------------
-- 2. Table
-- ---------------------------------------------------------------------------
create table if not exists public.combined_invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null unique,
  customer_id text not null references public.customers (id) on delete restrict,
  currency text not null check (currency in ('USD','TZS','AED')),
  issue_date date not null,
  due_date date,
  note text,
  shipment_ids text[] not null check (cardinality(shipment_ids) > 0),
  -- One entry per shipment, as it stood when the invoice was issued.
  lines jsonb not null,
  total_invoiced numeric(18,2) not null,
  total_paid numeric(18,2) not null,
  total_due numeric(18,2) not null check (total_due > 0),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','REPLACED','CANCELLED')),
  replaced_by uuid references public.combined_invoices (id) on delete set null,
  cancelled_at timestamptz,
  cancelled_by text,
  cancel_reason text,
  idempotency_key uuid not null unique,
  created_by text not null,
  created_at timestamptz not null default now()
);

create index if not exists combined_invoices_customer_idx
  on public.combined_invoices (customer_id, created_at desc);
create index if not exists combined_invoices_shipments_idx
  on public.combined_invoices using gin (shipment_ids);

alter table public.combined_invoices enable row level security;
revoke all on public.combined_invoices from anon, authenticated;
grant select on public.combined_invoices to authenticated;
drop policy if exists "staff can read combined invoices" on public.combined_invoices;
create policy "staff can read combined invoices" on public.combined_invoices
  for select to authenticated using ((select public.is_active_staff()));

-- Payments made against a combined invoice are recorded as customer payment
-- batches, linked back to the invoice.
alter table public.customer_payment_batches
  add column if not exists combined_invoice_id uuid references public.combined_invoices (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------
create or replace function public.combined_invoice_actor()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  select profile.email into v_email
  from public.staff_profiles as profile
  where profile.id = (select auth.uid())
    and profile.active
    and not profile.must_change_password;
  if v_email is null then raise exception 'An active staff session is required.'; end if;
  return v_email;
end;
$$;
revoke all on function public.combined_invoice_actor() from public, anon, authenticated;

-- Current balance of one posted shipment invoice (invoice + billable extra
-- charges - posted payments), the same sum record_customer_payment() uses.
create or replace function public.shipment_invoice_balance(p_shipment_id text)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(shipment.invoice_amount, shipment.total_amount, 0)
    + coalesce((
        select sum(charge.amount) from public.cargo_extra_charges as charge
        where charge.shipment_id = shipment.id
          and charge.status = 'ACTIVE'
          and charge.charge_direction = 'billable_to_customer'), 0)
    - coalesce((
        select sum(payment.amount) from public.payment_records as payment
        where payment.shipment_id = shipment.id and payment.status = 'POSTED'), 0)
  from public.shipments as shipment
  where shipment.id = p_shipment_id
$$;
revoke all on function public.shipment_invoice_balance(text) from public, anon, authenticated;

create or replace function public.next_combined_invoice_number()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prefix text := public.document_prefix('INVOICE') || '-C';
  v_day text := public.document_number_day();
  v_number text;
  v_attempts integer := 0;
begin
  loop
    v_number := v_prefix || '-' || v_day || '-'
      || lpad(public.bump_document_counter('COMBINED_INVOICE', v_day)::text, 4, '0');
    exit when not exists (select 1 from public.combined_invoices where invoice_number = v_number)
      and not exists (select 1 from public.shipments where invoice_number = v_number);
    v_attempts := v_attempts + 1;
    if v_attempts >= 10000 then raise exception 'Could not allocate a free combined invoice number.'; end if;
  end loop;
  return v_number;
end;
$$;
revoke all on function public.next_combined_invoice_number() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Issue a combined invoice
-- ---------------------------------------------------------------------------
create or replace function public.create_combined_invoice(
  p_customer_id text,
  p_currency text,
  p_shipment_ids text[],
  p_issue_date date,
  p_due_date date,
  p_note text,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.combined_invoice_actor();
  v_existing public.combined_invoices%rowtype;
  v_invoice public.combined_invoices%rowtype;
  v_requested text[];
  v_lines jsonb;
  v_ids text[];
  v_invoiced numeric(18,2);
  v_paid numeric(18,2);
  v_due numeric(18,2);
  v_bad text;
begin
  if p_idempotency_key is null then raise exception 'An idempotency key is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('combined-invoice:' || p_idempotency_key::text, 0));
  select * into v_existing from public.combined_invoices where idempotency_key = p_idempotency_key;
  if v_existing.id is not null then
    if v_existing.customer_id is distinct from p_customer_id or v_existing.currency is distinct from p_currency then
      raise exception 'Idempotency key was already used for a different invoice.';
    end if;
    return to_jsonb(v_existing) || jsonb_build_object('idempotentReplay', true);
  end if;

  if p_currency not in ('USD','TZS','AED') then raise exception 'Unsupported invoice currency.'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id) then
    raise exception 'Customer not found.';
  end if;
  if p_issue_date is null then raise exception 'Choose the invoice date.'; end if;
  if p_due_date is not null and p_due_date < p_issue_date then
    raise exception 'The due date cannot be before the invoice date.';
  end if;

  v_requested := (select array_agg(distinct id) from unnest(p_shipment_ids) as id where id is not null);

  -- Lock the customer's invoices in a fixed order so a payment recorded at the
  -- same moment cannot change a balance between reading and saving it.
  perform 1
  from public.shipments as shipment
  where shipment.customer_id = p_customer_id
    and (v_requested is null or shipment.id = any (v_requested))
  order by shipment.created_at, shipment.id
  for update;

  if v_requested is not null then
    select shipment_id into v_bad
    from unnest(v_requested) as shipment_id
    where not exists (
      select 1 from public.shipments as shipment
      where shipment.id = shipment_id
        and shipment.customer_id = p_customer_id
        and shipment.voided_at is null
        and shipment.accounting_journal_entry_id is not null
        and coalesce(shipment.invoice_currency, shipment.currency) = p_currency
        and public.shipment_invoice_balance(shipment.id) > 0.005
    )
    limit 1;
    if v_bad is not null then
      raise exception 'Shipment % is not an unpaid % invoice of this customer.', v_bad, p_currency;
    end if;
  end if;

  select
    jsonb_agg(jsonb_build_object(
      'shipmentId', open_invoice.id,
      'trackingNumber', open_invoice.tracking_number,
      'invoiceNumber', open_invoice.invoice_number,
      'date', open_invoice.created_at,
      'description', open_invoice.description,
      'route', concat_ws(' to ', nullif(open_invoice.origin, ''), nullif(open_invoice.destination_city, '')),
      'shipmentType', open_invoice.shipment_type,
      'weightKg', open_invoice.weight_kg,
      'volumeCbm', open_invoice.volume_cbm,
      'pieces', open_invoice.pcs,
      'invoiced', open_invoice.invoiced,
      'paid', open_invoice.invoiced - open_invoice.balance,
      'balance', open_invoice.balance
    ) order by open_invoice.created_at, open_invoice.id),
    array_agg(open_invoice.id order by open_invoice.created_at, open_invoice.id),
    coalesce(sum(open_invoice.invoiced), 0),
    coalesce(sum(open_invoice.invoiced - open_invoice.balance), 0),
    coalesce(sum(open_invoice.balance), 0)
  into v_lines, v_ids, v_invoiced, v_paid, v_due
  from (
    select shipment.*,
      round(public.shipment_invoice_balance(shipment.id), 2) as balance,
      round(public.shipment_invoice_balance(shipment.id) + coalesce((
        select sum(payment.amount) from public.payment_records as payment
        where payment.shipment_id = shipment.id and payment.status = 'POSTED'), 0), 2) as invoiced
    from public.shipments as shipment
    where shipment.customer_id = p_customer_id
      and shipment.voided_at is null
      and shipment.accounting_journal_entry_id is not null
      and coalesce(shipment.invoice_currency, shipment.currency) = p_currency
      and (v_requested is null or shipment.id = any (v_requested))
  ) as open_invoice
  where open_invoice.balance > 0.005;

  if v_ids is null or cardinality(v_ids) = 0 then
    raise exception 'This customer has no unpaid % invoices.', p_currency;
  end if;

  insert into public.combined_invoices (
    invoice_number, customer_id, currency, issue_date, due_date, note, shipment_ids, lines,
    total_invoiced, total_paid, total_due, idempotency_key, created_by
  ) values (
    public.next_combined_invoice_number(), p_customer_id, p_currency, p_issue_date, p_due_date,
    nullif(btrim(coalesce(p_note, '')), ''), v_ids, v_lines,
    v_invoiced, v_paid, v_due, p_idempotency_key, v_actor
  )
  returning * into v_invoice;

  -- Older active combined invoices covering any of these shipments are replaced.
  update public.combined_invoices
  set status = 'REPLACED', replaced_by = v_invoice.id
  where status = 'ACTIVE'
    and id <> v_invoice.id
    and shipment_ids && v_ids;

  return to_jsonb(v_invoice) || jsonb_build_object('idempotentReplay', false);
end;
$$;

revoke all on function public.create_combined_invoice(text, text, text[], date, date, text, uuid) from public, anon;
grant execute on function public.create_combined_invoice(text, text, text[], date, date, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Cancel a combined invoice (the shipment invoices are untouched)
-- ---------------------------------------------------------------------------
create or replace function public.cancel_combined_invoice(p_combined_invoice_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.combined_invoice_actor();
  v_invoice public.combined_invoices%rowtype;
begin
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'Give a reason for cancelling.'; end if;
  select * into v_invoice from public.combined_invoices where id = p_combined_invoice_id for update;
  if v_invoice.id is null then raise exception 'Combined invoice not found.'; end if;
  if v_invoice.status <> 'ACTIVE' then raise exception 'Only an active combined invoice can be cancelled.'; end if;
  update public.combined_invoices
  set status = 'CANCELLED', cancelled_at = now(), cancelled_by = v_actor, cancel_reason = btrim(p_reason)
  where id = p_combined_invoice_id
  returning * into v_invoice;
  return to_jsonb(v_invoice);
end;
$$;

revoke all on function public.cancel_combined_invoice(uuid, text) from public, anon;
grant execute on function public.cancel_combined_invoice(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Pay a combined invoice
-- ---------------------------------------------------------------------------
-- Same result shape as record_customer_payment(), but only the shipments on
-- the combined invoice are paid (oldest first).
create or replace function public.record_combined_invoice_payment(
  p_combined_invoice_id uuid,
  p_amount numeric,
  p_method text,
  p_payment_date date,
  p_note text,
  p_idempotency_key uuid,
  p_receiving_account_code text default '1010'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := public.combined_invoice_actor();
  v_invoice public.combined_invoices%rowtype;
  v_batch public.customer_payment_batches%rowtype;
  v_remaining numeric(18,2);
  v_outstanding numeric(18,2) := 0;
  v_part numeric(18,2);
  v_row record;
  v_result jsonb;
  v_allocations jsonb := '[]'::jsonb;
  v_payment_ids text[] := '{}';
begin
  if p_idempotency_key is null then raise exception 'An idempotency key is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('customer-payment:' || p_idempotency_key::text, 0));

  select * into v_invoice from public.combined_invoices where id = p_combined_invoice_id;
  if v_invoice.id is null then raise exception 'Combined invoice not found.'; end if;

  select * into v_batch from public.customer_payment_batches where idempotency_key = p_idempotency_key;
  if v_batch.idempotency_key is not null then
    if v_batch.combined_invoice_id is distinct from p_combined_invoice_id
       or v_batch.amount is distinct from round(p_amount, 2) then
      raise exception 'Idempotency key was already used for a different payment request.';
    end if;
    return v_batch.result || jsonb_build_object('idempotentReplay', true);
  end if;

  if v_invoice.status = 'CANCELLED' then raise exception 'This combined invoice was cancelled.'; end if;
  if p_amount is null or round(p_amount, 2) <= 0 then raise exception 'Payment amount must be greater than zero.'; end if;

  perform 1
  from public.shipments as shipment
  where shipment.id = any (v_invoice.shipment_ids)
  order by shipment.created_at, shipment.id
  for update;

  create temporary table if not exists pg_temp.combined_invoice_open (
    shipment_id text, tracking_number text, invoice_number text, balance numeric(18,2), sort_order integer
  ) on commit drop;
  truncate pg_temp.combined_invoice_open;

  insert into pg_temp.combined_invoice_open
  select open_invoice.id, open_invoice.tracking_number, open_invoice.invoice_number, open_invoice.balance,
         row_number() over (order by open_invoice.created_at, open_invoice.id)
  from (
    select shipment.id, shipment.tracking_number, shipment.invoice_number, shipment.created_at,
      round(public.shipment_invoice_balance(shipment.id), 2) as balance
    from public.shipments as shipment
    where shipment.id = any (v_invoice.shipment_ids)
      and shipment.customer_id = v_invoice.customer_id
      and shipment.voided_at is null
      and shipment.accounting_journal_entry_id is not null
      and coalesce(shipment.invoice_currency, shipment.currency) = v_invoice.currency
  ) as open_invoice
  where open_invoice.balance > 0.005;

  select coalesce(sum(balance), 0) into v_outstanding from pg_temp.combined_invoice_open;
  if v_outstanding <= 0 then raise exception 'This combined invoice is already fully paid.'; end if;
  if round(p_amount, 2) > v_outstanding + 0.01 then
    raise exception 'Payment exceeds the % still owed on this combined invoice (%).', v_invoice.currency, v_outstanding;
  end if;

  v_remaining := round(p_amount, 2);
  for v_row in select * from pg_temp.combined_invoice_open order by sort_order loop
    exit when v_remaining <= 0;
    v_part := least(v_row.balance, v_remaining);
    v_result := public.record_payment(
      v_row.shipment_id, v_part, v_invoice.currency, p_method, p_payment_date,
      coalesce(nullif(btrim(coalesce(p_note, '')), '') || ' · ', '') || v_invoice.invoice_number,
      md5(p_idempotency_key::text || ':' || v_row.shipment_id)::uuid,
      p_receiving_account_code
    );
    v_payment_ids := v_payment_ids || (v_result -> 'payment' ->> 'id');
    v_allocations := v_allocations || jsonb_build_array(jsonb_build_object(
      'shipmentId', v_row.shipment_id,
      'trackingNumber', v_row.tracking_number,
      'invoiceNumber', v_row.invoice_number,
      'balanceBefore', v_row.balance,
      'amount', v_part,
      'payment', v_result -> 'payment',
      'shipmentAmountPaid', v_result -> 'shipmentAmountPaid',
      'shipmentUpdatedAt', v_result -> 'shipmentUpdatedAt'
    ));
    v_remaining := v_remaining - v_part;
  end loop;

  v_result := jsonb_build_object(
    'customerId', v_invoice.customer_id,
    'combinedInvoiceId', v_invoice.id,
    'combinedInvoiceNumber', v_invoice.invoice_number,
    'currency', v_invoice.currency,
    'amount', round(p_amount, 2),
    'outstandingBefore', v_outstanding,
    'outstandingAfter', v_outstanding - round(p_amount, 2),
    'allocations', v_allocations,
    'idempotentReplay', false
  );

  insert into public.customer_payment_batches (
    idempotency_key, customer_id, currency, amount, method, payment_date, payment_ids, result, created_by, combined_invoice_id
  ) values (
    p_idempotency_key, v_invoice.customer_id, v_invoice.currency, round(p_amount, 2), btrim(p_method), p_payment_date,
    v_payment_ids, v_result, v_actor, v_invoice.id
  );

  return v_result;
end;
$$;

revoke all on function public.record_combined_invoice_payment(uuid, numeric, text, date, text, uuid, text) from public, anon;
grant execute on function public.record_combined_invoice_payment(uuid, numeric, text, date, text, uuid, text) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261218090000', 'combined_customer_invoices') on conflict (version) do nothing;
