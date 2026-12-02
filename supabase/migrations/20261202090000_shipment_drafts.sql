-- Unfinished shipments ("drafts").
--
-- While staff record a new shipment, the form is saved here automatically so
-- that leaving the page, closing the tab or signing out never loses the work;
-- the person resumes exactly where they stopped, on any device.
--
-- Drafts live in their own table on purpose: they are NOT shipments. They
-- never receive a KML-SHP / KML-INV number (numbers are still allocated only
-- by create_shipment when the draft is finally submitted), and they never
-- appear in shipment lists, public tracking, invoices, payments or reports.
-- Each draft is private to the staff member who started it.

create table if not exists public.shipment_drafts (
  id uuid primary key,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  current_step smallint not null default 0 check (current_step between 0 and 7),
  customer_label text not null default '' check (length(customer_label) <= 200),
  shipping_method text not null default '' check (length(shipping_method) <= 40),
  form_data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(form_data) = 'object' and pg_column_size(form_data) <= 200000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists shipment_drafts_created_by_updated_idx
  on public.shipment_drafts (created_by, updated_at desc);

alter table public.shipment_drafts enable row level security;

drop policy if exists shipment_drafts_own_select on public.shipment_drafts;
drop policy if exists shipment_drafts_own_insert on public.shipment_drafts;
drop policy if exists shipment_drafts_own_update on public.shipment_drafts;
drop policy if exists shipment_drafts_own_delete on public.shipment_drafts;

create policy shipment_drafts_own_select on public.shipment_drafts for select to authenticated
  using (created_by = (select auth.uid()) and (select public.is_active_staff()));
create policy shipment_drafts_own_insert on public.shipment_drafts for insert to authenticated
  with check (created_by = (select auth.uid()) and (select public.is_active_staff()));
create policy shipment_drafts_own_update on public.shipment_drafts for update to authenticated
  using (created_by = (select auth.uid()) and (select public.is_active_staff()))
  with check (created_by = (select auth.uid()) and (select public.is_active_staff()));
create policy shipment_drafts_own_delete on public.shipment_drafts for delete to authenticated
  using (created_by = (select auth.uid()) and (select public.is_active_staff()));

revoke all on public.shipment_drafts from anon;
grant select, insert, update, delete on public.shipment_drafts to authenticated;

-- Create-or-update in one call. Runs as the caller, so the RLS policies above
-- decide everything: a draft id that belongs to someone else is rejected.
create or replace function public.save_shipment_draft(
  p_id uuid,
  p_current_step integer,
  p_customer_label text,
  p_shipping_method text,
  p_form_data jsonb
)
returns public.shipment_drafts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.shipment_drafts;
begin
  if (select auth.uid()) is null then
    raise exception 'You must be signed in to save a draft.';
  end if;
  if p_id is null then
    raise exception 'Draft id is required.';
  end if;

  insert into public.shipment_drafts as d (id, created_by, current_step, customer_label, shipping_method, form_data)
  values (
    p_id,
    (select auth.uid()),
    least(greatest(coalesce(p_current_step, 0), 0), 7),
    left(coalesce(p_customer_label, ''), 200),
    left(coalesce(p_shipping_method, ''), 40),
    coalesce(p_form_data, '{}'::jsonb)
  )
  on conflict (id) do update
    set current_step = excluded.current_step,
        customer_label = excluded.customer_label,
        shipping_method = excluded.shipping_method,
        form_data = excluded.form_data,
        updated_at = now()
    where d.created_by = (select auth.uid())
  returning * into v_row;

  if v_row.id is null then
    raise exception 'This draft belongs to another user.';
  end if;
  return v_row;
end;
$$;

revoke all on function public.save_shipment_draft(uuid, integer, text, text, jsonb) from public, anon;
grant execute on function public.save_shipment_draft(uuid, integer, text, text, jsonb) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261202090000', 'shipment_drafts')
on conflict (version) do nothing;
