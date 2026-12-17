-- Pay a customer's balance across several invoices / shipments at once.
--
-- record_customer_payment() takes one amount from a customer in one currency
-- and spreads it over that customer's unpaid invoices in that currency, oldest
-- shipment first. Each invoice gets its own normal payment and receipt through
-- record_payment(), so balances, journals and receipt numbering work exactly as
-- for a single payment. Everything happens in one transaction: either every
-- invoice is paid or nothing is saved.
--
-- The call is idempotent: the same idempotency key returns the first result
-- (stored in customer_payment_batches) instead of paying twice.

set lock_timeout = '5s';
set statement_timeout = '60s';

create table if not exists public.customer_payment_batches (
  idempotency_key uuid primary key,
  customer_id text not null references public.customers (id) on delete restrict,
  currency text not null,
  amount numeric(18,2) not null check (amount > 0),
  method text not null,
  payment_date date not null,
  payment_ids text[] not null,
  result jsonb not null,
  created_by text not null,
  created_at timestamptz not null default now()
);

create index if not exists customer_payment_batches_customer_idx
  on public.customer_payment_batches (customer_id, created_at desc);

alter table public.customer_payment_batches enable row level security;
revoke all on public.customer_payment_batches from anon, authenticated;
grant select on public.customer_payment_batches to authenticated;
drop policy if exists "staff can read customer payment batches" on public.customer_payment_batches;
create policy "staff can read customer payment batches" on public.customer_payment_batches
  for select to authenticated using ((select public.is_active_staff()));

create or replace function public.record_customer_payment(
  p_customer_id text,
  p_amount numeric,
  p_currency text,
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
  v_actor uuid := (select auth.uid());
  v_actor_email text;
  v_batch public.customer_payment_batches%rowtype;
  v_remaining numeric(18,2);
  v_outstanding numeric(18,2) := 0;
  v_part numeric(18,2);
  v_row record;
  v_result jsonb;
  v_allocations jsonb := '[]'::jsonb;
  v_payment_ids text[] := '{}';
begin
  select profile.email
  into v_actor_email
  from public.staff_profiles as profile
  where profile.id = v_actor
    and profile.active
    and not profile.must_change_password;
  if v_actor_email is null then raise exception 'An active staff session is required.'; end if;

  if p_idempotency_key is null then raise exception 'An idempotency key is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('customer-payment:' || p_idempotency_key::text, 0));

  select * into v_batch
  from public.customer_payment_batches
  where idempotency_key = p_idempotency_key;
  if v_batch.idempotency_key is not null then
    if v_batch.customer_id is distinct from p_customer_id
       or v_batch.amount is distinct from round(p_amount, 2)
       or v_batch.currency is distinct from p_currency then
      raise exception 'Idempotency key was already used for a different payment request.';
    end if;
    return v_batch.result || jsonb_build_object('idempotentReplay', true);
  end if;

  if p_amount is null or round(p_amount, 2) <= 0 then raise exception 'Payment amount must be greater than zero.'; end if;
  if p_currency not in ('USD','TZS','AED') then raise exception 'Unsupported payment currency.'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id) then
    raise exception 'Customer not found.';
  end if;

  -- Lock this customer's payable invoices in a fixed order so two cashiers
  -- paying the same customer at once cannot both spend the same balance.
  perform 1
  from public.shipments as shipment
  where shipment.customer_id = p_customer_id
    and shipment.voided_at is null
    and shipment.accounting_journal_entry_id is not null
    and coalesce(shipment.invoice_currency, shipment.currency) = p_currency
  order by shipment.created_at, shipment.id
  for update;

  create temporary table if not exists pg_temp.customer_payment_open (
    shipment_id text, tracking_number text, invoice_number text, balance numeric(18,2), sort_order integer
  ) on commit drop;
  truncate pg_temp.customer_payment_open;

  insert into pg_temp.customer_payment_open
  select open_invoice.id, open_invoice.tracking_number, open_invoice.invoice_number, open_invoice.balance,
         row_number() over (order by open_invoice.created_at, open_invoice.id)
  from (
    select shipment.id, shipment.tracking_number, shipment.invoice_number, shipment.created_at,
      coalesce(shipment.invoice_amount, shipment.total_amount, 0)
      + coalesce((
          select sum(charge.amount) from public.cargo_extra_charges as charge
          where charge.shipment_id = shipment.id
            and charge.status = 'ACTIVE'
            and charge.charge_direction = 'billable_to_customer'), 0)
      - coalesce((
          select sum(payment.amount) from public.payment_records as payment
          where payment.shipment_id = shipment.id and payment.status = 'POSTED'), 0) as balance
    from public.shipments as shipment
    where shipment.customer_id = p_customer_id
      and shipment.voided_at is null
      and shipment.accounting_journal_entry_id is not null
      and coalesce(shipment.invoice_currency, shipment.currency) = p_currency
  ) as open_invoice
  where open_invoice.balance > 0.005;

  select coalesce(sum(balance), 0) into v_outstanding from pg_temp.customer_payment_open;
  if v_outstanding <= 0 then
    raise exception 'This customer has no unpaid % invoices.', p_currency;
  end if;
  if round(p_amount, 2) > v_outstanding + 0.01 then
    raise exception 'Payment exceeds the customer''s outstanding % balance of %.', p_currency, v_outstanding;
  end if;

  v_remaining := round(p_amount, 2);
  for v_row in select * from pg_temp.customer_payment_open order by sort_order loop
    exit when v_remaining <= 0;
    v_part := least(v_row.balance, v_remaining);
    v_result := public.record_payment(
      v_row.shipment_id, v_part, p_currency, p_method, p_payment_date, p_note,
      -- One stable key per invoice, derived from the request key.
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
    'customerId', p_customer_id,
    'currency', p_currency,
    'amount', round(p_amount, 2),
    'outstandingBefore', v_outstanding,
    'outstandingAfter', v_outstanding - round(p_amount, 2),
    'allocations', v_allocations,
    'idempotentReplay', false
  );

  insert into public.customer_payment_batches (
    idempotency_key, customer_id, currency, amount, method, payment_date, payment_ids, result, created_by
  ) values (
    p_idempotency_key, p_customer_id, p_currency, round(p_amount, 2), btrim(p_method), p_payment_date,
    v_payment_ids, v_result, v_actor_email
  );

  return v_result;
end;
$$;

revoke all on function public.record_customer_payment(text, numeric, text, text, date, text, uuid, text) from public, anon;
grant execute on function public.record_customer_payment(text, numeric, text, text, date, text, uuid, text) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261217090000', 'customer_combined_payment') on conflict (version) do nothing;
