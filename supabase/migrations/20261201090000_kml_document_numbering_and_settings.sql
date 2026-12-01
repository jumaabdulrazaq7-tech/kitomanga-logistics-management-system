-- KITOMANGA LOGISTICS — document numbering, company settings and setup fixes.
--
-- 1. company_settings: adds every column the app reads and writes (several were
--    referenced by the UI but never created, so saving Company Settings failed
--    on a fresh database), document prefixes, payment methods, branches and
--    notification preferences, plus the single 'default' row with KITOMANGA
--    defaults. Contact details are deliberately left blank: they must be
--    entered by an administrator from verified company information.
-- 2. document_number_counters + next_document_number(): one race-safe counter
--    per (document type, day). Formats (prefixes editable in settings):
--      Shipment      KML-SHP-YYYYMMDD-0001
--      Invoice       KML-INV-YYYYMMDD-0001   (same suffix as its shipment)
--      Receipt       KML-RCP-YYYYMMDD-0001
--      Packing list  KML-PL-YYYYMMDD-0001
--      GRN           KML-GRN-YYYYMMDD-0001   (reserved; no GRN module yet)
--      Customer      KML-CUS-0001            (running, not per day)
-- 3. allocate_shipment_numbers(), record_payment(): use the counters.
-- 4. Triggers assign packing-list and customer numbers server-side.
-- 5. Company settings writes are restricted to Admins (was Admin + Manager).
--
-- Idempotent: safe to run more than once.

set lock_timeout = '5s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. Company settings
-- ---------------------------------------------------------------------------
alter table public.company_settings
  add column if not exists short_name text not null default '',
  add column if not exists logo_path text not null default '',
  add column if not exists whatsapp text not null default '',
  add column if not exists dubai_address text not null default '',
  add column if not exists dubai_phone text not null default '',
  add column if not exists dubai_email text not null default '',
  add column if not exists tanzania_address text not null default '',
  add column if not exists tanzania_phone text not null default '',
  add column if not exists tanzania_email text not null default '',
  add column if not exists registration_number text not null default '',
  add column if not exists iban text not null default '',
  add column if not exists payment_instructions text not null default '',
  add column if not exists invoice_footer text not null default '',
  add column if not exists receipt_footer text not null default '',
  add column if not exists quote_footer text not null default '',
  add column if not exists packing_list_footer text not null default '',
  add column if not exists powered_by_text text not null default '',
  add column if not exists tracking_prefix text not null default 'KML-SHP',
  add column if not exists invoice_prefix text not null default 'KML-INV',
  add column if not exists receipt_prefix text not null default 'KML-RCP',
  add column if not exists packing_list_prefix text not null default 'KML-PL',
  add column if not exists grn_prefix text not null default 'KML-GRN',
  add column if not exists customer_prefix text not null default 'KML-CUS',
  add column if not exists document_number_timezone text not null default 'Asia/Dubai',
  add column if not exists primary_color text not null default '#023A99',
  add column if not exists secondary_color text not null default '#D90714',
  add column if not exists accent_color text not null default '#022B6F',
  add column if not exists payment_methods text[] not null
    default array['Bank Transfer','Cash','M-Pesa','Tigopesa','Airtel Money','Cheque','Online Transfer'],
  add column if not exists branches jsonb not null default '[]'::jsonb,
  add column if not exists notify_customer_on_status_change boolean not null default false,
  add column if not exists notify_customer_on_payment boolean not null default false,
  add column if not exists updated_at timestamptz not null default now();

do $$
declare
  v_name text;
  v_check text;
begin
  foreach v_name in array array['tracking_prefix','invoice_prefix','receipt_prefix','packing_list_prefix','grn_prefix','customer_prefix'] loop
    if not exists (
      select 1 from pg_constraint
      where conname = 'company_settings_' || v_name || '_format_check'
        and conrelid = 'public.company_settings'::regclass
    ) then
      v_check := format(
        'alter table public.company_settings add constraint %I check (%I ~ %L)',
        'company_settings_' || v_name || '_format_check', v_name, '^[A-Z0-9]+(-[A-Z0-9]+)*$'
      );
      execute v_check;
    end if;
  end loop;
  foreach v_name in array array['primary_color','secondary_color','accent_color'] loop
    if not exists (
      select 1 from pg_constraint
      where conname = 'company_settings_' || v_name || '_hex_check'
        and conrelid = 'public.company_settings'::regclass
    ) then
      execute format(
        'alter table public.company_settings add constraint %I check (%I ~ %L)',
        'company_settings_' || v_name || '_hex_check', v_name, '^#[0-9A-Fa-f]{6}$'
      );
    end if;
  end loop;
  if not exists (
    select 1 from pg_constraint
    where conname = 'company_settings_branches_array_check'
      and conrelid = 'public.company_settings'::regclass
  ) then
    alter table public.company_settings
      add constraint company_settings_branches_array_check check (jsonb_typeof(branches) = 'array');
  end if;
end $$;

-- The app always reads/updates the row with id 'default'. Business contact
-- details stay blank until an administrator enters verified information.
insert into public.company_settings (
  id, company_name, short_name, business_type, default_currency,
  default_origin, default_destination_country, supported_destination_cities, website
) values (
  'default', 'KITOMANGA LOGISTICS', 'KITOMANGA', 'Cargo & Logistics', 'TZS',
  'Dubai, UAE', 'Tanzania',
  array['Dar es Salaam','Zanzibar','Arusha','Dodoma','Mwanza','Mbeya','Morogoro','Tanga','Kigoma','Tabora','Mtwara','Iringa','Moshi','Songea','Other'],
  'https://kitomangalogistics.com'
)
on conflict (id) do nothing;

-- Company settings drive every printed document, so only Admins may change
-- them (matches the app, where settings.edit is an Admin-only permission).
-- All active staff can still read them.
drop policy if exists "admin manager can insert settings" on public.company_settings;
drop policy if exists "admin manager can update settings" on public.company_settings;
drop policy if exists "admin manager can delete settings" on public.company_settings;
drop policy if exists "admins can insert settings" on public.company_settings;
drop policy if exists "admins can update settings" on public.company_settings;
create policy "admins can insert settings" on public.company_settings
  for insert to authenticated with check (public.is_staff_admin());
create policy "admins can update settings" on public.company_settings
  for update to authenticated using (public.is_staff_admin()) with check (public.is_staff_admin());

create or replace function public.touch_company_settings()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists company_settings_touch on public.company_settings;
create trigger company_settings_touch
  before update on public.company_settings
  for each row execute function public.touch_company_settings();

-- Settings changes are recorded for audit (who changed which fields).
create table if not exists public.company_settings_audit (
  id bigint generated by default as identity primary key,
  changed_by uuid,
  changed_at timestamptz not null default now(),
  changed_fields text[] not null,
  old_values jsonb not null,
  new_values jsonb not null
);
alter table public.company_settings_audit enable row level security;
revoke all on public.company_settings_audit from public, anon, authenticated;
grant select on public.company_settings_audit to authenticated;
drop policy if exists "admins read settings audit" on public.company_settings_audit;
create policy "admins read settings audit" on public.company_settings_audit
  for select to authenticated using (public.is_staff_admin());

create or replace function public.audit_company_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb := to_jsonb(old) - 'updated_at';
  v_new jsonb := to_jsonb(new) - 'updated_at';
  v_fields text[];
begin
  select coalesce(array_agg(key order by key), '{}')
  into v_fields
  from jsonb_each(v_new) as changed(key, value)
  where v_old -> key is distinct from value;
  if cardinality(v_fields) > 0 then
    insert into public.company_settings_audit (changed_by, changed_fields, old_values, new_values)
    values (
      (select auth.uid()), v_fields,
      (select coalesce(jsonb_object_agg(key, v_old -> key), '{}') from unnest(v_fields) as key),
      (select coalesce(jsonb_object_agg(key, v_new -> key), '{}') from unnest(v_fields) as key)
    );
  end if;
  return new;
end;
$$;
revoke all on function public.audit_company_settings() from public, anon, authenticated;

drop trigger if exists company_settings_audit_changes on public.company_settings;
create trigger company_settings_audit_changes
  after update on public.company_settings
  for each row execute function public.audit_company_settings();

-- ---------------------------------------------------------------------------
-- 2. Race-safe document counters
-- ---------------------------------------------------------------------------
create table if not exists public.document_number_counters (
  doc_type text not null check (doc_type in ('SHIPMENT','RECEIPT','PACKING_LIST','GRN','CUSTOMER')),
  scope_key text not null check (scope_key = 'ALL' or scope_key ~ '^[0-9]{8}$'),
  last_value bigint not null check (last_value >= 0),
  updated_at timestamptz not null default now(),
  primary key (doc_type, scope_key)
);
alter table public.document_number_counters enable row level security;
revoke all on public.document_number_counters from public, anon, authenticated;

create or replace function public.normalize_document_prefix(p_prefix text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    btrim(regexp_replace(regexp_replace(upper(coalesce(p_prefix, '')), '[^A-Z0-9-]', '', 'g'), '-+', '-', 'g'), '-'),
    ''
  )
$$;

-- Returns the prefix configured for a document type (normalised).
create or replace function public.document_prefix(p_doc_type text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_settings public.company_settings%rowtype;
  v_prefix text;
begin
  select * into v_settings from public.company_settings where id = 'default';
  v_prefix := case p_doc_type
    when 'SHIPMENT' then v_settings.tracking_prefix
    when 'INVOICE' then v_settings.invoice_prefix
    when 'RECEIPT' then v_settings.receipt_prefix
    when 'PACKING_LIST' then v_settings.packing_list_prefix
    when 'GRN' then v_settings.grn_prefix
    when 'CUSTOMER' then v_settings.customer_prefix
  end;
  return coalesce(public.normalize_document_prefix(v_prefix), case p_doc_type
    when 'SHIPMENT' then 'KML-SHP'
    when 'INVOICE' then 'KML-INV'
    when 'RECEIPT' then 'KML-RCP'
    when 'PACKING_LIST' then 'KML-PL'
    when 'GRN' then 'KML-GRN'
    when 'CUSTOMER' then 'KML-CUS'
    else 'KML'
  end);
end;
$$;

create or replace function public.document_number_day()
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
    return to_char(now() at time zone coalesce(v_zone, 'Asia/Dubai'), 'YYYYMMDD');
  exception when others then
    return to_char(now() at time zone 'Asia/Dubai', 'YYYYMMDD');
  end;
end;
$$;

-- Increments and returns the next value for a counter. The INSERT ... ON
-- CONFLICT DO UPDATE takes a row lock, so concurrent callers are serialised
-- and can never receive the same value.
create or replace function public.bump_document_counter(p_doc_type text, p_scope_key text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next bigint;
begin
  insert into public.document_number_counters as counter (doc_type, scope_key, last_value)
  values (p_doc_type, p_scope_key, 1)
  on conflict (doc_type, scope_key)
  do update set last_value = counter.last_value + 1, updated_at = now()
  returning counter.last_value into v_next;
  return v_next;
end;
$$;

create or replace function public.next_document_number(p_doc_type text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prefix text;
  v_day text;
  v_next bigint;
  v_number text;
  v_attempts integer := 0;
begin
  if p_doc_type not in ('RECEIPT','PACKING_LIST','GRN','CUSTOMER') then
    raise exception 'Unsupported document type %.', p_doc_type;
  end if;
  v_prefix := public.document_prefix(p_doc_type);
  v_day := public.document_number_day();
  loop
    if p_doc_type = 'CUSTOMER' then
      v_next := public.bump_document_counter(p_doc_type, 'ALL');
      v_number := v_prefix || '-' || lpad(v_next::text, 4, '0');
    else
      v_next := public.bump_document_counter(p_doc_type, v_day);
      v_number := v_prefix || '-' || v_day || '-' || lpad(v_next::text, 4, '0');
    end if;
    -- Skip any number already used (e.g. after a prefix change back and forth).
    exit when not (
      (p_doc_type = 'RECEIPT' and exists (select 1 from public.payment_records where receipt_number = v_number))
      or (p_doc_type = 'PACKING_LIST' and exists (select 1 from public.packing_lists where list_id = v_number))
      or (p_doc_type = 'CUSTOMER' and exists (select 1 from public.customers where customer_code = v_number))
    );
    v_attempts := v_attempts + 1;
    if v_attempts >= 10000 then
      raise exception 'Could not allocate a free % number.', p_doc_type;
    end if;
  end loop;
  return v_number;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Shipment + invoice numbers (shared suffix)
-- ---------------------------------------------------------------------------
create or replace function public.allocate_shipment_numbers(
  out tracking_number text,
  out invoice_number text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shipment_prefix text := public.document_prefix('SHIPMENT');
  v_invoice_prefix text := public.document_prefix('INVOICE');
  v_day text := public.document_number_day();
  v_next bigint;
  v_attempts integer := 0;
begin
  loop
    v_next := public.bump_document_counter('SHIPMENT', v_day);
    tracking_number := v_shipment_prefix || '-' || v_day || '-' || lpad(v_next::text, 4, '0');
    invoice_number := v_invoice_prefix || '-' || v_day || '-' || lpad(v_next::text, 4, '0');
    exit when not exists (
      select 1 from public.shipments as shipment
      where shipment.tracking_number = allocate_shipment_numbers.tracking_number
         or shipment.invoice_number = allocate_shipment_numbers.invoice_number
    );
    v_attempts := v_attempts + 1;
    if v_attempts >= 10000 then
      raise exception 'Could not allocate a free shipment number for %.', v_day;
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3b. Receipts — record_payment() as in 20260911091000, numbering replaced
-- ---------------------------------------------------------------------------
create or replace function public.record_payment(
  p_shipment_id text,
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
  v_shipment public.shipments%rowtype;
  v_payment public.payment_records%rowtype;
  v_receipt_number text;
  v_billable_charges numeric(18,2);
  v_total_due numeric(18,2);
  v_amount_paid numeric(18,2);
  v_shipment_updated_at text;
begin
  select profile.email
  into v_actor_email
  from public.staff_profiles as profile
  where profile.id = v_actor
    and profile.active
    and not profile.must_change_password;
  if v_actor_email is null then raise exception 'An active staff session is required.'; end if;

  if p_idempotency_key is null then raise exception 'An idempotency key is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));

  select * into v_payment
  from public.payment_records
  where idempotency_key = p_idempotency_key;
  if v_payment.id is not null then
    if v_payment.shipment_id is distinct from p_shipment_id
       or v_payment.amount is distinct from p_amount
       or v_payment.currency is distinct from p_currency
       or v_payment.method is distinct from btrim(p_method)
       or v_payment.date is distinct from p_payment_date::text then
      raise exception 'Idempotency key was already used for a different payment request.';
    end if;
    select shipment.* into v_shipment
    from public.shipments as shipment
    where shipment.id = v_payment.shipment_id
    for update;
    if v_shipment.id is null then raise exception 'Shipment not found.'; end if;
    select coalesce(sum(payment.amount), 0)
    into v_amount_paid
    from public.payment_records as payment
    where payment.shipment_id = v_payment.shipment_id and payment.status = 'POSTED';
    select coalesce(sum(charge.amount), 0)
    into v_billable_charges
    from public.cargo_extra_charges as charge
    where charge.shipment_id = v_payment.shipment_id
      and charge.status = 'ACTIVE'
      and charge.charge_direction = 'billable_to_customer';
    v_total_due := coalesce(v_shipment.invoice_amount, v_shipment.total_amount, 0) + v_billable_charges;
    update public.shipments
    set amount_paid = v_amount_paid, updated_at = now()::text
    where id = v_payment.shipment_id
    returning updated_at into v_shipment_updated_at;
    return jsonb_build_object(
      'payment', to_jsonb(v_payment),
      'shipmentAmountPaid', v_amount_paid,
      'shipmentUpdatedAt', v_shipment_updated_at,
      'totalDue', v_total_due,
      'idempotentReplay', true
    );
  end if;

  if p_amount is null or p_amount <= 0 then raise exception 'Payment amount must be greater than zero.'; end if;
  if p_currency not in ('USD','TZS','AED') then raise exception 'Unsupported payment currency.'; end if;
  if nullif(btrim(p_method), '') is null then raise exception 'Payment method is required.'; end if;
  if p_payment_date is null then raise exception 'Payment date is required.'; end if;
  if p_receiving_account_code not in ('1000','1010') then
    raise exception 'Payments may be received into Cash or Bank only.';
  end if;

  select * into v_shipment
  from public.shipments
  where id = p_shipment_id
  for update;
  if v_shipment.id is null then raise exception 'Shipment not found.'; end if;
  if v_shipment.voided_at is not null then raise exception 'Payments cannot be recorded against a voided shipment.'; end if;
  if v_shipment.accounting_journal_entry_id is null then
    raise exception 'The related invoice must be posted before receiving payment.';
  end if;
  if p_currency is distinct from coalesce(v_shipment.invoice_currency, v_shipment.currency) then
    raise exception 'Payment currency must match invoice currency %.', coalesce(v_shipment.invoice_currency, v_shipment.currency);
  end if;

  select coalesce(sum(charge.amount), 0)
  into v_billable_charges
  from public.cargo_extra_charges as charge
  where charge.shipment_id = p_shipment_id
    and charge.status = 'ACTIVE'
    and charge.charge_direction = 'billable_to_customer';
  v_total_due := coalesce(v_shipment.invoice_amount, v_shipment.total_amount, 0) + v_billable_charges;

  select coalesce(sum(payment.amount), 0)
  into v_amount_paid
  from public.payment_records as payment
  where payment.shipment_id = p_shipment_id and payment.status = 'POSTED';
  if v_amount_paid + p_amount > v_total_due + 0.01 then
    raise exception 'Payment exceeds the outstanding invoice balance.';
  end if;

  -- KITOMANGA: receipt numbers come from the shared, race-safe document
  -- counter (default format KML-RCP-YYYYMMDD-0001).
  v_receipt_number := public.next_document_number('RECEIPT');

  insert into public.payment_records (
    id, receipt_number, shipment_id, amount, currency, method, date, note,
    status, idempotency_key, created_at, created_by
  ) values (
    gen_random_uuid()::text, v_receipt_number, p_shipment_id, p_amount,
    p_currency, btrim(p_method), p_payment_date::text, nullif(btrim(p_note), ''),
    'DRAFT', p_idempotency_key, now()::text, v_actor_email
  ) returning * into v_payment;

  perform public.post_payment_accounting(v_payment.id, p_receiving_account_code);

  select payment.* into v_payment
  from public.payment_records as payment
  where payment.id = v_payment.id;
  select coalesce(sum(payment.amount), 0)
  into v_amount_paid
  from public.payment_records as payment
  where payment.shipment_id = p_shipment_id and payment.status = 'POSTED';

  update public.shipments
  set amount_paid = v_amount_paid, updated_at = now()::text
  where id = p_shipment_id
  returning updated_at into v_shipment_updated_at;

  return jsonb_build_object(
    'payment', to_jsonb(v_payment),
    'shipmentAmountPaid', v_amount_paid,
    'shipmentUpdatedAt', v_shipment_updated_at,
    'totalDue', v_total_due,
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.record_payment(text, numeric, text, text, date, text, uuid, text) from public, anon;
grant execute on function public.record_payment(text, numeric, text, text, date, text, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Packing-list and customer numbers assigned by triggers
-- ---------------------------------------------------------------------------
create or replace function public.assign_packing_list_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.list_id := public.next_document_number('PACKING_LIST');
  return new;
end;
$$;

drop trigger if exists packing_lists_assign_number on public.packing_lists;
create trigger packing_lists_assign_number
  before insert on public.packing_lists
  for each row execute function public.assign_packing_list_number();

create or replace function public.protect_packing_list_number()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.list_id is distinct from old.list_id then
    raise exception 'Packing list numbers cannot be changed.';
  end if;
  return new;
end;
$$;

drop trigger if exists packing_lists_protect_number on public.packing_lists;
create trigger packing_lists_protect_number
  before update of list_id on public.packing_lists
  for each row execute function public.protect_packing_list_number();

alter table public.customers add column if not exists customer_code text;
create unique index if not exists customers_customer_code_uidx on public.customers (customer_code);

create or replace function public.assign_customer_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.customer_code := public.next_document_number('CUSTOMER');
  elsif new.customer_code is distinct from old.customer_code then
    raise exception 'Customer numbers cannot be changed.';
  end if;
  return new;
end;
$$;

drop trigger if exists customers_assign_number on public.customers;
create trigger customers_assign_number
  before insert or update of customer_code on public.customers
  for each row execute function public.assign_customer_number();

-- Backfill numbers for any customers created before this migration, oldest first.
do $$
declare
  v_customer record;
begin
  alter table public.customers disable trigger customers_assign_number;
  for v_customer in
    select id from public.customers where customer_code is null order by created_at, id
  loop
    update public.customers
    set customer_code = public.next_document_number('CUSTOMER')
    where id = v_customer.id;
  end loop;
  alter table public.customers enable trigger customers_assign_number;
end $$;

alter table public.customers alter column customer_code set not null;

revoke all on function
  public.document_prefix(text),
  public.document_number_day(),
  public.bump_document_counter(text, text),
  public.next_document_number(text),
  public.assign_packing_list_number(),
  public.assign_customer_number(),
  public.allocate_shipment_numbers()
from public, anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261201090000', 'kml_document_numbering_and_settings')
on conflict (version) do nothing;
