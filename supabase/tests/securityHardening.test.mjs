import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 20261216120000_security_hardening: inactive self sign-ups, guarded direct
// shipment writes, masked public tracking, refunds gate and login throttling.
const db = await database()
const admin = '11111111-1111-1111-1111-111111111111'
const staff = '22222222-2222-2222-2222-222222222222'
const stranger = '33333333-3333-3333-3333-333333333333'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows
const as = async (id, role) => {
  await db.exec('reset role')
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  if (role) await db.exec(`set role ${role}`)
}

const body = {
  status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
  customerId: '', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Synthetic test cargo', weightKg: 10, volumeCbm: 0, pcs: 2, shippingRate: 'USD 10 / KG',
  baseRate: 100, otherCharges: 0, discount: 0, totalAmount: 100, currency: 'USD',
  customerNameSnapshot: 'Synthetic Customer Name', customerPhoneSnapshot: '+255700000000', customerEmailSnapshot: '',
  pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: 100, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: 100,
  notes: '', createdBy: 'tester@example.test',
}
const items = [{ itemNumber: 1, description: 'Box of parts', quantity: 2, unit: 'BOX', sortOrder: 0 }]

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@example.test'),($2,'staff@example.test'),($3,'stranger@example.test')`, [admin, staff, stranger])
  const fresh = await sql('select active from public.staff_profiles where id=$1', [stranger])
  assert.equal(fresh[0].active, false)
  await as(stranger, 'authenticated')
  assert.equal((await sql('select * from public.customers')).length, 0)
  assert.equal((await sql('select public.is_active_staff() as ok'))[0].ok, false)
  pass('a new Auth user (e.g. a self sign-up) is inactive and sees no business data')

  await as(null)
  await sql("update public.staff_profiles set role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set role='Operations Staff',must_change_password=false,active=true where id=$1", [staff])
  await as(admin, 'authenticated')
  const created = (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as r',
    [randomUUID(), JSON.stringify(body), JSON.stringify(items)]))[0].r
  const { id, tracking_number: number } = created.shipment

  await as(staff, 'authenticated')
  await assert.rejects(() => sql('update public.shipments set amount_paid=100 where id=$1', [id]), /Amount paid/)
  await assert.rejects(() => sql("update public.shipments set voided_at=now(), voided_reason='x' where id=$1", [id]), /Void Shipment/)
  await assert.rejects(() => sql('update public.shipments set is_on_hold=true where id=$1', [id]), /hold/)
  await assert.rejects(() => sql("update public.shipments set tracking_number='KML-SHP-FAKE' where id=$1", [id]), /immutable/)
  await assert.rejects(() => sql('update public.shipments set delivered_at=now() where id=$1', [id]), /status update/)
  await assert.rejects(() => sql(`insert into public.shipments(id, tracking_number, status, customer_id, origin, destination, destination_city, description, shipping_rate, currency)
                                  values ('shp-x','KML-SHP-X','RECEIVED',null,'a','b','c','d','e','USD')`), /Create Shipment/)
  await sql("update public.shipments set notes='Fragile, keep dry' where id=$1", [id])
  assert.equal((await sql('select notes from public.shipments where id=$1', [id]))[0].notes, 'Fragile, keep dry')
  pass('direct API writes cannot change amount paid, void, hold, timeline or numbers, nor insert shipments; notes still save')

  await as(admin, 'authenticated')
  await sql("select public.set_shipment_hold($1, true, 'Customs documents missing')", [id])
  await sql("select public.set_shipment_hold($1, false, null)", [id])
  await sql(`select public.record_payment($1, 40, 'USD', 'Cash', current_date, 'deposit', $2::uuid)`, [id, randomUUID()])
  assert.equal(Number((await sql('select amount_paid from public.shipments where id=$1', [id]))[0].amount_paid), 40)
  pass('the role-checked RPCs (hold, record payment) still update those fields')

  await as(null, 'anon')
  const tracked = (await sql('select public.track_shipment($1) as r', [`  ${number.toLowerCase()} `]))[0].r
  assert.equal(tracked.shipmentNumber, number)
  assert.equal(tracked.receiver, 'S*** C*** N***')
  assert.ok(!JSON.stringify(tracked).includes('Synthetic'))
  assert.equal((await sql("select public.track_shipment('x') as r"))[0].r, null)
  assert.equal((await sql("select public.track_shipment('KML%') as r"))[0].r, null)
  await as(admin, 'authenticated')
  await sql("select public.void_shipment($1, 'test')", [id])
  await as(null, 'anon')
  assert.equal((await sql('select public.track_shipment($1) as r', [number]))[0].r, null)
  await assert.rejects(() => sql('select public.mask_person_name($1)', ['x']), /permission denied/)
  pass('public tracking shows initials only, rejects malformed numbers and hides voided shipments')

  await as(null)
  await sql("update public.staff_profiles set active=false where id=$1", [staff])
  await as(staff, 'authenticated')
  assert.equal((await sql('select * from public.payment_refunds')).length, 0)
  await as(null)
  const policy = await sql(`select 1 from pg_policies where tablename='payment_refunds' and policyname='active staff access gate' and permissive='RESTRICTIVE'`)
  assert.equal(policy.length, 1)
  pass('payment refunds have the active-staff gate')

  await as(null, 'authenticated')
  await assert.rejects(() => sql("select public.staff_login_record('x', false)"), /permission denied/)
  await assert.rejects(() => sql('select * from public.staff_login_attempts'), /permission denied/)
  await assert.rejects(() => sql('select public.revoke_staff_sessions($1)', [admin]), /permission denied/)
  await as(null)
  for (let i = 0; i < 4; i++) await sql("select public.staff_login_record(' Someone@Example.test ', false)")
  assert.equal((await sql("select public.staff_login_locked_seconds('someone@example.test') s"))[0].s, 0)
  await sql("select public.staff_login_record('someone@example.test', false)")
  const locked = (await sql("select public.staff_login_locked_seconds('someone@example.test') s"))[0].s
  assert.ok(locked > 800 && locked <= 900, `locked for ${locked}s`)
  await sql("select public.staff_login_record('other@example.test', false)")
  await sql("select public.staff_login_record('other@example.test', true)")
  assert.equal((await sql("select failed_count from public.staff_login_attempts where identifier='other@example.test'"))[0].failed_count, 0)
  const resets = []
  for (let i = 0; i < 4; i++) resets.push((await sql("select public.staff_reset_request_allowed('reset@example.test') ok"))[0].ok)
  assert.deepEqual(resets, [true, true, true, false])
  pass('login throttling: 5 wrong passwords lock for 15 minutes, 3 reset emails per hour, service role only')

  console.log(`SUCCESS: ${checks} security hardening checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
