import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// Public website tracking RPC: get_public_shipment_tracking(lookup_tracking_number).
// Verifies the customer-safe projection, anon access, normalisation and that
// voided shipments, customer data, prices and notes are never returned.
const db = await database()
const admin = '11111111-1111-1111-1111-111111111111'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows
const as = async (id, role) => {
  await db.exec('reset role')
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  if (role) await db.exec(`set role ${role}`)
}
const track = async value => (await sql('select public.get_public_shipment_tracking($1) as r', [value]))[0].r

const body = {
  status: 'RECEIVED', shipmentType: 'Sea Cargo', cargoCategory: 'General Cargo', serviceType: 'Sea Cargo',
  customerId: '', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Synthetic test cargo', weightKg: 10, volumeCbm: 0, pcs: 2, shippingRate: 'USD 12 / KG',
  baseRate: 98765, otherCharges: 0, discount: 0, totalAmount: 98765, currency: 'USD',
  customerNameSnapshot: 'Synthetic Customer', customerPhoneSnapshot: '+255700000000', customerEmailSnapshot: 'c@example.test',
  pricingUnit: 'KG', standardRateUsd: 12, appliedRateUsd: 12, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: 98765, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: 98765,
  notes: 'SECRET INTERNAL NOTE', createdBy: 'tester@example.test',
}
const items = [{ itemNumber: 1, description: 'Box of parts', quantity: 2, unit: 'BOX', sortOrder: 0 }]

try {
  await sql("insert into auth.users(id,email) values($1,'admin@example.test')", [admin])
  await sql("update public.staff_profiles set role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await as(admin, 'authenticated')
  const created = (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as r',
    [randomUUID(), JSON.stringify(body), JSON.stringify(items)]))[0].r
  const { id, tracking_number: number } = created.shipment

  // Move the shipment to DISPATCHED with history rows (superuser, bypassing UI flow).
  await as(null)
  // Replace the "created" history row (dated today) with fixed dates, so the
  // expected dates below do not depend on the day the test runs.
  await sql('alter table public.shipment_status_history disable trigger user')
  await sql('delete from public.shipment_status_history where shipment_id = $1', [id])
  await sql('alter table public.shipment_status_history enable trigger user')
  await sql(`insert into public.shipment_status_history(shipment_id, previous_status, new_status, location, internal_note, public_note, changed_at)
             values ($1, null, 'RECEIVED', 'Dubai', 'internal A', null, '2026-12-01T08:00:00Z'),
                    ($1, 'RECEIVED', 'PACKED', 'Dubai', 'internal B', null, '2026-12-02T08:00:00Z'),
                    ($1, 'PACKED', 'DISPATCHED', 'Jebel Ali', 'internal C', null, '2026-12-03T08:00:00Z')`, [id])
  await sql("select set_config('app.status_transition_authorized', 'true', false)")
  await sql("update public.shipments set status='DISPATCHED' where id=$1", [id])

  await as(null, 'anon')
  const result = await track(`  ${number.toLowerCase()} `)
  assert.equal(result.tracking_number, number)
  assert.equal(result.current_status, 'Dispatched from Dubai')
  assert.equal(result.origin, 'Dubai, UAE')
  assert.equal(result.destination, 'Dar es Salaam, Tanzania')
  assert.equal(result.shipment_method, 'Sea Cargo')
  assert.equal(result.estimated_date, null)
  assert.ok(result.date_received.startsWith('2026-12-01'))
  assert.ok(result.latest_update.startsWith('2026-12-03'))
  pass('anon can look up a shipment by tracking number (case and space insensitive)')

  assert.deepEqual(Object.keys(result).sort(), ['current_status', 'date_received', 'destination', 'estimated_date',
    'latest_update', 'origin', 'shipment_method', 'timeline', 'tracking_number'])
  const text = JSON.stringify(result)
  for (const secret of ['Synthetic Customer', '+255700000000', 'c@example.test', 'SECRET INTERNAL NOTE', 'internal A', '98765', 'USD'])
    assert.ok(!text.includes(secret), `leaked ${secret}`)
  pass('response contains only the website projection: no customer, price, payment or note data')

  assert.equal(result.timeline.length, 7)
  assert.deepEqual(result.timeline.map(step => step.completed), [true, true, true, false, false, false, false])
  assert.ok(result.timeline[2].date.startsWith('2026-12-03'))
  assert.equal(result.timeline[3].date, null)
  pass('timeline marks completed milestones with dates and leaves future ones open')

  assert.equal(await track('KML-SHP-19990101-9999'), null)
  assert.equal(await track('abc'), null)
  assert.equal(await track("x' or 1=1 --"), null)
  assert.equal(await track(null), null)
  pass('unknown, too short and malformed references return null')

  await assert.rejects(sql('select count(*) from public.shipments'))
  pass('anon still has no direct table access')

  await as(null)
  await sql("update public.shipments set is_on_hold=true where id=$1", [id])
  await as(null, 'anon')
  assert.equal((await track(number)).current_status, 'On Hold')
  await as(null)
  await sql("update public.shipments set voided_at=now() where id=$1", [id])
  await as(null, 'anon')
  assert.equal(await track(number), null)
  pass('on-hold shows a neutral status and voided shipments are hidden')

  console.log(`\n${checks} website tracking checks passed`)
}
finally { await db.close() }
