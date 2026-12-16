-- Proof of delivery photos.
--
-- shipment_delivery_confirmations already records who collected the cargo
-- (name, phone, time, releasing staff) when a shipment is marked Delivered,
-- and has a proof_storage_path column that nothing filled. This adds a
-- private Storage bucket for a photo of the signed delivery note, the
-- collector's ID or the cargo being handed over, and an RPC that links the
-- uploaded photo to the confirmation.
--
-- Files live at <shipment id>/<timestamp>.<ext>. Any active staff member can
-- view them and add one for a shipment that has a delivery confirmation;
-- only an Admin can delete or overwrite one.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'delivery-proofs', 'delivery-proofs', false,
  5242880, -- 5 MB
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "staff can read delivery proofs" on storage.objects;
create policy "staff can read delivery proofs" on storage.objects
  for select to authenticated
  using (bucket_id = 'delivery-proofs' and public.is_active_staff());

drop policy if exists "staff can add delivery proofs" on storage.objects;
create policy "staff can add delivery proofs" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'delivery-proofs'
    and public.is_active_staff()
    and name ~ '^[0-9A-Za-z-]{1,64}/[0-9]{10,16}\.(jpg|jpeg|png|webp)$'
    and exists (
      select 1 from public.shipment_delivery_confirmations as confirmation
      where confirmation.shipment_id = (storage.foldername(name))[1]
    )
  );

drop policy if exists "admins can replace delivery proofs" on storage.objects;
create policy "admins can replace delivery proofs" on storage.objects
  for update to authenticated
  using (bucket_id = 'delivery-proofs' and public.is_staff_admin())
  with check (bucket_id = 'delivery-proofs' and public.is_staff_admin());

drop policy if exists "admins can remove delivery proofs" on storage.objects;
create policy "admins can remove delivery proofs" on storage.objects
  for delete to authenticated
  using (bucket_id = 'delivery-proofs' and public.is_staff_admin());

create or replace function public.attach_delivery_proof(p_shipment_id text, p_path text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_confirmation public.shipment_delivery_confirmations%rowtype;
  v_previous text;
begin
  select profile.name into v_actor_name
  from public.staff_profiles as profile
  where profile.id = v_actor and profile.active and not profile.must_change_password;
  if v_actor_name is null then
    raise exception 'An active staff session is required.';
  end if;
  if p_path is null or p_path !~ ('^' || regexp_replace(coalesce(p_shipment_id, ''), '([^0-9A-Za-z-])', '', 'g') || '/[0-9]{10,16}\.(jpg|jpeg|png|webp)$')
     or coalesce(p_shipment_id, '') !~ '^[0-9A-Za-z-]{1,64}$' then
    raise exception 'The delivery photo path is not valid for this shipment.';
  end if;
  select * into v_confirmation
  from public.shipment_delivery_confirmations
  where shipment_id = p_shipment_id
  for update;
  if v_confirmation.id is null then
    raise exception 'This shipment has no delivery confirmation yet.';
  end if;
  if v_confirmation.proof_storage_path is not null and not public.is_staff_admin() then
    raise exception 'A delivery photo is already attached. Only an Admin can replace it.';
  end if;

  v_previous := v_confirmation.proof_storage_path;
  update public.shipment_delivery_confirmations
  set proof_storage_path = p_path
  where id = v_confirmation.id
  returning * into v_confirmation;

  insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
  values ('DELIVERY_PROOF_ATTACHED', 'shipment', p_shipment_id, v_actor, v_actor_name,
    jsonb_build_object('path', p_path, 'replaced_path', v_previous));

  return to_jsonb(v_confirmation);
end;
$$;

revoke all on function public.attach_delivery_proof(text, text) from public, anon;
grant execute on function public.attach_delivery_proof(text, text) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261216160000', 'delivery_proof_photos') on conflict (version) do nothing;
