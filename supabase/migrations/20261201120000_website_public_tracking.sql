-- Public tracking for the company website (www.kitomangalogistics.com).
--
-- The website's server route calls the RPC `get_public_shipment_tracking`
-- with `{ "lookup_tracking_number": "..." }` using the publishable (anon) key.
-- This function returns ONLY the customer-safe projection the website expects:
--   tracking_number, current_status, origin, destination, shipment_method,
--   date_received, estimated_date, latest_update, timeline[{status,date,completed}]
-- It never returns customer names or contacts, prices, payments, invoice
-- data, internal notes, staff names or hold reasons. Voided shipments are
-- treated as not found. No table grants are added for anon.

create or replace function public.get_public_shipment_tracking(lookup_tracking_number text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_number text := upper(btrim(coalesce(lookup_tracking_number, '')));
  v_shipment public.shipments%rowtype;
  v_steps text[] := array['RECEIVED', 'PACKED', 'DISPATCHED', 'ON_TRANSIT', 'IN_CUSTOMS', 'ARRIVED', 'DELIVERED'];
  v_current int;
begin
  if length(v_number) < 5 or length(v_number) > 40 or v_number !~ '^[A-Z0-9_-]+$' then
    return null;
  end if;

  select * into v_shipment
  from public.shipments
  where upper(tracking_number) = v_number
    and voided_at is null;
  if not found then return null; end if;

  v_current := coalesce(array_position(v_steps, v_shipment.status), 1);

  return jsonb_build_object(
    'tracking_number', v_shipment.tracking_number,
    'current_status', case when v_shipment.is_on_hold then 'On Hold'
                           else public.shipment_status_label(v_shipment.status) end,
    'origin', v_shipment.origin,
    'destination', concat_ws(', ', nullif(v_shipment.destination_city, ''), nullif(v_shipment.destination, '')),
    'shipment_method', v_shipment.shipment_type,
    'date_received', coalesce(
      (select min(history.changed_at) from public.shipment_status_history as history
       where history.shipment_id = v_shipment.id and history.new_status = 'RECEIVED')::text,
      v_shipment.created_at),
    'estimated_date', null,
    'latest_update', coalesce(
      (select max(history.changed_at) from public.shipment_status_history as history
       where history.shipment_id = v_shipment.id)::text,
      v_shipment.updated_at),
    'timeline', (
      select jsonb_agg(jsonb_build_object(
        'status', public.shipment_status_label(step.code),
        'date', case when step.position <= v_current then (
          select max(history.changed_at) from public.shipment_status_history as history
          where history.shipment_id = v_shipment.id and history.new_status = step.code)::text end,
        'completed', step.position <= v_current
      ) order by step.position)
      from unnest(v_steps) with ordinality as step(code, position)
    )
  );
end;
$$;

revoke all on function public.get_public_shipment_tracking(text) from public;
grant execute on function public.get_public_shipment_tracking(text) to anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261201120000', 'website_public_tracking')
on conflict (version) do nothing;
