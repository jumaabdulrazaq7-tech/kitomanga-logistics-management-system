-- Entries ChatGPT or Claude saves on a staff member's instructions (ai-assistant Edge
-- Function). save_through_assistant() runs the app's own business functions as
-- that staff member and logs the entry in the same transaction, so an entry is
-- either saved and logged, or not saved at all. Repeating a request id returns
-- the logged result instead of saving again.
begin;

create table if not exists public.assistant_entries (
  request_id uuid primary key,
  staff_id uuid not null references public.staff_profiles(id),
  staff_name text not null,
  tool text not null check (length(tool) between 1 and 60),
  summary text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists assistant_entries_created_idx on public.assistant_entries (created_at desc);
create index if not exists assistant_entries_staff_idx on public.assistant_entries (staff_id, created_at desc);

alter table public.assistant_entries enable row level security;
revoke all on public.assistant_entries from public, anon, authenticated;
grant select on public.assistant_entries to authenticated;
drop policy if exists "own assistant entries, all for admins" on public.assistant_entries;
create policy "own assistant entries, all for admins" on public.assistant_entries for select to authenticated
  using ((select public.is_active_staff()) and (staff_id = (select auth.uid()) or (select public.is_staff_admin())));

create or replace function public.log_assistant_entry(p_request_id uuid, p_tool text, p_summary text, p_result jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  select name into v_name from public.staff_profiles
  where id = (select auth.uid()) and active and not must_change_password and role in ('Admin', 'Manager');
  if v_name is null then raise exception 'Working through an AI assistant requires Manager or Admin access.'; end if;
  insert into public.assistant_entries (request_id, staff_id, staff_name, tool, summary, result)
  values (p_request_id, (select auth.uid()), v_name, p_tool, left(p_summary, 8000), p_result);
end;
$$;

-- Security invoker: table policies apply here, and each business function
-- makes its own role checks. No table or function names are taken as input.
create or replace function public.save_through_assistant(p_request_id uuid, p_tool text, p_summary text, p_args jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  a jsonb := coalesce(p_args, '{}'::jsonb);
  v_saved public.assistant_entries%rowtype;
  v jsonb;
  v_id text;
begin
  if p_request_id is null or nullif(btrim(p_summary), '') is null then raise exception 'A request id and a summary are required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('assistant:' || p_request_id::text, 0));
  select * into v_saved from public.assistant_entries where request_id = p_request_id;
  if v_saved.request_id is not null then
    return jsonb_build_object('replayed', true, 'summary', v_saved.summary, 'result', v_saved.result);
  end if;

  case p_tool
  when 'add_customer' then
    insert into public.customers (id, name, company, phone, email, address, city, notes, created_at, updated_at)
    values ((floor(extract(epoch from clock_timestamp()) * 1000))::bigint::text || '-' || substr(md5(p_request_id::text), 1, 7),
      a ->> 'name', a ->> 'company', a ->> 'phone', a ->> 'email', a ->> 'address', a ->> 'city', a ->> 'notes',
      public.business_today(), public.business_today())
    returning jsonb_build_object('customer', name, 'customer_number', customer_code) into v;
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
    v := jsonb_build_object('shipment', v -> 'shipment' ->> 'tracking_number', 'invoice', v -> 'shipment' ->> 'invoice_number');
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
  else
    raise exception 'Unsupported entry.';
  end case;

  perform public.log_assistant_entry(p_request_id, p_tool, p_summary, v);
  return jsonb_build_object('replayed', false, 'summary', p_summary, 'result', v);
end;
$$;

revoke all on function public.log_assistant_entry(uuid, text, text, jsonb), public.save_through_assistant(uuid, text, text, jsonb) from public, anon;
grant execute on function public.log_assistant_entry(uuid, text, text, jsonb), public.save_through_assistant(uuid, text, text, jsonb) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261229200000', 'assistant_entries') on conflict (version) do nothing;

commit;
