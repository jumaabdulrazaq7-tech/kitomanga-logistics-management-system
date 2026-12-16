-- Share documents (invoices, receipts, GRNs, packing lists, labels,
-- statements) by email or WhatsApp with a secure, expiring link.
--
-- How it works:
--   1. The app makes the PDF and uploads it to the private bucket
--      `shared-documents` under a random name (<uuid>.pdf).
--   2. create_document_share() records what was shared, with whom, by whom,
--      and returns a random 64-character token ONCE. Only a SHA-256 hash of
--      the token is stored, so the table never holds a usable link.
--   3. The link is <app>/?document=<token>. That page asks the
--      `shared-document` Edge Function for the file; the function calls
--      open_document_share() (service role only), which checks the token is
--      not expired or revoked, counts the download, and only then streams the
--      PDF. Storage paths and Storage URLs are never shown to the recipient.
--   4. Staff can revoke a link at any time (revoke_document_share).
-- Link lifetime defaults to company_settings.document_share_expiry_hours
-- (72 hours) and may be 1 hour to 30 days.

set lock_timeout = '5s';
set statement_timeout = '60s';

alter table public.company_settings
  add column if not exists document_share_expiry_hours integer not null default 72;
alter table public.company_settings drop constraint if exists company_settings_document_share_expiry_check;
alter table public.company_settings
  add constraint company_settings_document_share_expiry_check
  check (document_share_expiry_hours between 1 and 720);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shared-documents', 'shared-documents', false, 10485760, array['application/pdf'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "staff can add shared documents" on storage.objects;
create policy "staff can add shared documents" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'shared-documents'
    and public.is_active_staff()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$'
  );

drop policy if exists "staff can read shared documents" on storage.objects;
create policy "staff can read shared documents" on storage.objects
  for select to authenticated
  using (bucket_id = 'shared-documents' and public.is_active_staff());

drop policy if exists "admins can remove shared documents" on storage.objects;
create policy "admins can remove shared documents" on storage.objects
  for delete to authenticated
  using (bucket_id = 'shared-documents' and public.is_staff_admin());

create table if not exists public.document_shares (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  document_type text not null check (document_type in (
    'INVOICE', 'PAYMENT_RECEIPT', 'GRN', 'PACKING_LIST', 'SHIPPING_LABEL', 'STATEMENT', 'OTHER'
  )),
  document_number text not null check (btrim(document_number) <> ''),
  file_name text not null check (file_name ~ '^[0-9A-Za-z._-]{1,120}\.pdf$'),
  storage_path text not null unique,
  shipment_id text references public.shipments (id) on delete set null,
  payment_id text references public.payment_records (id) on delete set null,
  packing_list_id text references public.packing_lists (id) on delete set null,
  customer_id text references public.customers (id) on delete set null,
  channel text not null check (channel in ('EMAIL', 'WHATSAPP', 'LINK')),
  recipient text,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid references public.staff_profiles (id) on delete set null,
  created_by uuid references public.staff_profiles (id) on delete set null,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  access_count integer not null default 0,
  last_accessed_at timestamptz,
  email_status text check (email_status in ('SENT', 'FAILED')),
  email_error text,
  emailed_at timestamptz
);

create index if not exists document_shares_shipment_idx on public.document_shares (shipment_id, created_at desc);
create index if not exists document_shares_payment_idx on public.document_shares (payment_id);
create index if not exists document_shares_customer_idx on public.document_shares (customer_id);

alter table public.document_shares enable row level security;
revoke all on public.document_shares from public, anon, authenticated;
grant select on public.document_shares to authenticated;
drop policy if exists "active staff can read document shares" on public.document_shares;
create policy "active staff can read document shares" on public.document_shares
  for select to authenticated using ((select public.is_active_staff()));

create or replace function public.document_share_token_hash(p_token text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
$$;
revoke all on function public.document_share_token_hash(text) from public, anon, authenticated;

create or replace function public.create_document_share(
  p_document_type text,
  p_document_number text,
  p_file_name text,
  p_storage_path text,
  p_channel text,
  p_recipient text default null,
  p_shipment_id text default null,
  p_payment_id text default null,
  p_packing_list_id text default null,
  p_customer_id text default null,
  p_expires_in_hours integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_hours integer;
  v_token text;
  v_share public.document_shares%rowtype;
begin
  select profile.name into v_actor_name
  from public.staff_profiles as profile
  where profile.id = v_actor and profile.active and not profile.must_change_password;
  if v_actor_name is null then
    raise exception 'An active staff session is required.';
  end if;

  if coalesce(p_storage_path, '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$' then
    raise exception 'The shared file path is not valid.';
  end if;
  if not exists (
    select 1 from storage.objects as object
    where object.bucket_id = 'shared-documents' and object.name = p_storage_path
  ) then
    raise exception 'The document file was not uploaded.';
  end if;
  if p_shipment_id is null and p_payment_id is null and p_packing_list_id is null and p_customer_id is null then
    raise exception 'A shared document must belong to a shipment, payment, packing list or customer.';
  end if;
  if p_shipment_id is not null and not exists (select 1 from public.shipments where id = p_shipment_id) then
    raise exception 'Shipment not found.';
  end if;
  if p_payment_id is not null and not exists (select 1 from public.payment_records where id = p_payment_id) then
    raise exception 'Payment not found.';
  end if;
  if p_packing_list_id is not null and not exists (select 1 from public.packing_lists where id = p_packing_list_id) then
    raise exception 'Packing list not found.';
  end if;
  if p_customer_id is not null and not exists (select 1 from public.customers where id = p_customer_id) then
    raise exception 'Customer not found.';
  end if;
  if p_channel = 'EMAIL' and coalesce(btrim(p_recipient), '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter a valid email address.';
  end if;

  select coalesce(p_expires_in_hours, settings.document_share_expiry_hours, 72)
  into v_hours
  from (select 1) as one
  left join public.company_settings as settings on settings.id = 'default';
  if v_hours < 1 or v_hours > 720 then
    raise exception 'A link can last from 1 hour to 30 days.';
  end if;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

  insert into public.document_shares (
    token_hash, document_type, document_number, file_name, storage_path,
    shipment_id, payment_id, packing_list_id, customer_id, channel, recipient,
    expires_at, created_by, created_by_name
  ) values (
    public.document_share_token_hash(v_token), p_document_type, btrim(p_document_number),
    p_file_name, p_storage_path, p_shipment_id, p_payment_id, p_packing_list_id,
    p_customer_id, p_channel, nullif(btrim(p_recipient), ''),
    now() + make_interval(hours => v_hours), v_actor, v_actor_name
  ) returning * into v_share;

  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values ('DOCUMENT_SHARED', 'document_share', v_share.id::text, v_actor, v_actor_name,
    jsonb_strip_nulls(jsonb_build_object(
      'document_type', v_share.document_type, 'document_number', v_share.document_number,
      'channel', v_share.channel, 'recipient', v_share.recipient,
      'shipment_id', v_share.shipment_id, 'payment_id', v_share.payment_id,
      'packing_list_id', v_share.packing_list_id, 'expires_at', v_share.expires_at)));

  return jsonb_build_object('id', v_share.id, 'token', v_token, 'expires_at', v_share.expires_at);
end;
$$;

revoke all on function public.create_document_share(text, text, text, text, text, text, text, text, text, text, integer) from public, anon;
grant execute on function public.create_document_share(text, text, text, text, text, text, text, text, text, text, integer) to authenticated;

create or replace function public.revoke_document_share(p_share_id uuid)
returns public.document_shares
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_share public.document_shares%rowtype;
begin
  select profile.name into v_actor_name
  from public.staff_profiles as profile
  where profile.id = v_actor and profile.active and not profile.must_change_password;
  if v_actor_name is null then
    raise exception 'An active staff session is required.';
  end if;

  update public.document_shares
  set revoked_at = now(), revoked_by = v_actor
  where id = p_share_id and revoked_at is null
  returning * into v_share;
  if v_share.id is null then raise exception 'Share link not found or already revoked.'; end if;

  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values ('DOCUMENT_SHARE_REVOKED', 'document_share', v_share.id::text, v_actor, v_actor_name,
    jsonb_build_object('document_number', v_share.document_number));
  return v_share;
end;
$$;

revoke all on function public.revoke_document_share(uuid) from public, anon;
grant execute on function public.revoke_document_share(uuid) to authenticated;

-- Called only by the shared-document Edge Function (service role).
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
    'file_name', v_share.file_name,
    'document_number', v_share.document_number,
    'document_type', v_share.document_type,
    'expires_at', v_share.expires_at,
    'company_name', v_company
  );
end;
$$;

revoke all on function public.open_document_share(text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.open_document_share(text) to service_role;
  end if;
end $$;

-- Called only by the send-document-email Edge Function (service role).
create or replace function public.record_document_share_email(
  p_share_id uuid, p_sent boolean, p_error text default null, p_actor uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_share public.document_shares%rowtype;
  v_actor_name text;
begin
  update public.document_shares
  set email_status = case when p_sent then 'SENT' else 'FAILED' end,
      email_error = case when p_sent then null else left(p_error, 500) end,
      emailed_at = now()
  where id = p_share_id
  returning * into v_share;
  if v_share.id is null then return; end if;
  select name into v_actor_name from public.staff_profiles where id = p_actor;
  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values (case when p_sent then 'DOCUMENT_EMAILED' else 'DOCUMENT_EMAIL_FAILED' end,
    'document_share', v_share.id::text, p_actor, coalesce(v_actor_name, v_share.created_by_name),
    jsonb_strip_nulls(jsonb_build_object('document_number', v_share.document_number,
      'recipient', v_share.recipient, 'error', case when p_sent then null else left(p_error, 500) end)));
end;
$$;

revoke all on function public.record_document_share_email(uuid, boolean, text, uuid) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.record_document_share_email(uuid, boolean, text, uuid) to service_role;
  end if;
end $$;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216171000', 'document_sharing')
on conflict (version) do nothing;
