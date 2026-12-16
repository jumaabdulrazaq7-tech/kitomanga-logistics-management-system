-- Proof of payment / receipt attachments for recorded payments.
--
-- Posted payment records are immutable (guard_posted_accounting_document), so
-- the attachment lives in its own table, one row per payment, linked by
-- payment_id. The file itself is in the private bucket `payment-receipts` at
-- <payment id>/<timestamp>.<ext> (JPG, PNG or PDF, at most 5 MB); only its
-- path and metadata are stored in the database. Active staff can view receipts
-- through short-lived signed URLs; anonymous users cannot.
-- Staff can attach a receipt to a payment that has none; replacing or
-- removing one is Admin-only. Every attach/replace/remove is in the
-- business audit log. Payments without a receipt keep working unchanged.

set lock_timeout = '5s';
set statement_timeout = '60s';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-receipts', 'payment-receipts', false,
  5242880, -- 5 MB
  array['image/jpeg', 'image/png', 'application/pdf']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "staff can read payment receipts" on storage.objects;
create policy "staff can read payment receipts" on storage.objects
  for select to authenticated
  using (bucket_id = 'payment-receipts' and public.is_active_staff());

drop policy if exists "staff can add payment receipts" on storage.objects;
create policy "staff can add payment receipts" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'payment-receipts'
    and public.is_active_staff()
    and name ~ '^[0-9A-Za-z_-]{1,64}/[0-9]{10,16}\.(jpg|jpeg|png|pdf)$'
    and exists (
      select 1 from public.payment_records as payment
      where payment.id = (storage.foldername(name))[1]
    )
  );

drop policy if exists "admins can remove payment receipts" on storage.objects;
create policy "admins can remove payment receipts" on storage.objects
  for delete to authenticated
  using (bucket_id = 'payment-receipts' and public.is_staff_admin());

create table if not exists public.payment_attachments (
  id uuid primary key default gen_random_uuid(),
  payment_id text not null unique references public.payment_records (id) on delete cascade,
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'application/pdf')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 5242880),
  uploaded_by uuid references public.staff_profiles (id) on delete set null,
  uploaded_by_name text not null,
  uploaded_at timestamptz not null default now()
);

alter table public.payment_attachments enable row level security;
revoke all on public.payment_attachments from public, anon, authenticated;
grant select on public.payment_attachments to authenticated;
drop policy if exists "active staff can read payment attachments" on public.payment_attachments;
create policy "active staff can read payment attachments" on public.payment_attachments
  for select to authenticated using ((select public.is_active_staff()));

create or replace function public.attach_payment_receipt(
  p_payment_id text,
  p_path text,
  p_file_name text,
  p_mime_type text,
  p_size_bytes integer
)
returns public.payment_attachments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_existing public.payment_attachments%rowtype;
  v_result public.payment_attachments%rowtype;
  v_extension text;
begin
  select profile.name into v_actor_name
  from public.staff_profiles as profile
  where profile.id = v_actor and profile.active and not profile.must_change_password;
  if v_actor_name is null then
    raise exception 'An active staff session is required.';
  end if;
  if coalesce(p_payment_id, '') !~ '^[0-9A-Za-z_-]{1,64}$'
     or coalesce(p_path, '') !~ ('^' || p_payment_id || '/[0-9]{10,16}\.(jpg|jpeg|png|pdf)$') then
    raise exception 'The receipt file path is not valid for this payment.';
  end if;
  if p_mime_type not in ('image/jpeg', 'image/png', 'application/pdf') then
    raise exception 'Use a JPG, PNG or PDF file.';
  end if;
  v_extension := lower(substring(p_path from '\.([a-z]+)$'));
  if (p_mime_type = 'application/pdf') <> (v_extension = 'pdf') then
    raise exception 'The file type does not match its extension.';
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 or p_size_bytes > 5242880 then
    raise exception 'The receipt must be 5 MB or smaller.';
  end if;
  if not exists (select 1 from public.payment_records where id = p_payment_id) then
    raise exception 'Payment not found.';
  end if;

  select * into v_existing from public.payment_attachments where payment_id = p_payment_id for update;
  if v_existing.id is not null and not public.is_staff_admin() then
    raise exception 'This payment already has a receipt. Only an Admin can replace it.';
  end if;

  insert into public.payment_attachments (
    payment_id, storage_path, file_name, mime_type, size_bytes, uploaded_by, uploaded_by_name
  ) values (
    p_payment_id, p_path, left(coalesce(nullif(btrim(p_file_name), ''), 'receipt'), 200),
    p_mime_type, p_size_bytes, v_actor, v_actor_name
  )
  on conflict (payment_id) do update set
    storage_path = excluded.storage_path,
    file_name = excluded.file_name,
    mime_type = excluded.mime_type,
    size_bytes = excluded.size_bytes,
    uploaded_by = excluded.uploaded_by,
    uploaded_by_name = excluded.uploaded_by_name,
    uploaded_at = now()
  returning * into v_result;

  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values (
    case when v_existing.id is null then 'PAYMENT_RECEIPT_ATTACHED' else 'PAYMENT_RECEIPT_REPLACED' end,
    'payment', p_payment_id, v_actor, v_actor_name,
    jsonb_strip_nulls(jsonb_build_object(
      'path', p_path, 'file_name', v_result.file_name, 'mime_type', p_mime_type,
      'size_bytes', p_size_bytes, 'replaced_path', v_existing.storage_path)));

  return v_result;
end;
$$;

revoke all on function public.attach_payment_receipt(text, text, text, text, integer) from public, anon;
grant execute on function public.attach_payment_receipt(text, text, text, text, integer) to authenticated;

create or replace function public.remove_payment_receipt(p_payment_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_existing public.payment_attachments%rowtype;
begin
  select profile.name into v_actor_name
  from public.staff_profiles as profile
  where profile.id = v_actor and profile.active and not profile.must_change_password and profile.role = 'Admin';
  if v_actor_name is null then
    raise exception 'Only an active Admin can remove a payment receipt.';
  end if;
  delete from public.payment_attachments where payment_id = p_payment_id returning * into v_existing;
  if v_existing.id is null then raise exception 'This payment has no receipt.'; end if;
  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values ('PAYMENT_RECEIPT_REMOVED', 'payment', p_payment_id, v_actor, v_actor_name,
    jsonb_build_object('path', v_existing.storage_path, 'file_name', v_existing.file_name));
end;
$$;

revoke all on function public.remove_payment_receipt(text) from public, anon;
grant execute on function public.remove_payment_receipt(text) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216172000', 'payment_receipt_attachments')
on conflict (version) do nothing;
