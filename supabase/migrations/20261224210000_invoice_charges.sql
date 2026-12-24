-- Several other charges added to an invoice in one step, on an existing
-- shipment or while the shipment is being created. Each line is a normal
-- billable row in cargo_extra_charges, created by create_cargo_extra_charge(),
-- so the role check, currency check, journal entry and audit trail are the
-- same as for a single charge. All-or-nothing: one bad line saves nothing.

set lock_timeout = '5s';
set statement_timeout = '60s';

create or replace function public.add_invoice_charges(
  p_shipment_id text,
  p_charges jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line jsonb;
  v_charge public.cargo_extra_charges%rowtype;
  v_result jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_charges) is distinct from 'array' or jsonb_array_length(p_charges) = 0 then
    raise exception 'Add at least one cargo charge.';
  end if;
  if jsonb_array_length(p_charges) > 50 then
    raise exception 'Too many cargo charges in one request.';
  end if;

  for v_line in select value from jsonb_array_elements(p_charges) loop
    v_charge := public.create_cargo_extra_charge(
      p_shipment_id,
      v_line ->> 'chargeType',
      v_line ->> 'customLabel',
      'billable_to_customer',
      (v_line ->> 'amount')::numeric,
      v_line ->> 'currency',
      (v_line ->> 'chargeDate')::date,
      v_line ->> 'note',
      null,
      (v_line ->> 'idempotencyKey')::uuid
    );
    -- A repeated key returns the saved charge; it must belong to this shipment.
    if v_charge.shipment_id is distinct from p_shipment_id or v_charge.status <> 'ACTIVE' then
      raise exception 'This cargo charge request was already used. Refresh and try again.';
    end if;
    v_result := v_result || jsonb_build_array(to_jsonb(v_charge));
  end loop;
  return v_result;
end;
$$;

revoke all on function public.add_invoice_charges(text, jsonb) from public, anon;
grant execute on function public.add_invoice_charges(text, jsonb) to authenticated;

-- The shipment, its invoice and the other charges are saved together or not
-- at all. Repeating a request that already succeeded returns what was saved
-- and never adds the charges again.
create or replace function public.create_shipment_with_charges(
  p_request_id uuid,
  p_shipment jsonb,
  p_items jsonb,
  p_charges jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_shipment_id text;
  v_charges jsonb;
begin
  v_result := public.create_shipment(p_request_id, p_shipment, p_items, true);
  v_shipment_id := v_result -> 'shipment' ->> 'id';
  if coalesce((v_result ->> 'replayed')::boolean, false) then
    select coalesce(jsonb_agg(to_jsonb(charge) order by charge.created_at), '[]'::jsonb) into v_charges
    from public.cargo_extra_charges as charge
    where charge.shipment_id = v_shipment_id
      and charge.status = 'ACTIVE'
      and charge.charge_direction = 'billable_to_customer';
  else
    v_charges := public.add_invoice_charges(v_shipment_id, p_charges);
  end if;
  return v_result || jsonb_build_object('charges', v_charges);
end;
$$;

revoke all on function public.create_shipment_with_charges(uuid, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.create_shipment_with_charges(uuid, jsonb, jsonb, jsonb) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261224210000', 'invoice_charges') on conflict (version) do nothing;
