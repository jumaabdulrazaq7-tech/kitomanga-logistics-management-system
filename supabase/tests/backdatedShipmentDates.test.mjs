import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 20261218100000_backdated_shipment_dates: a shipment can be entered with an
// earlier date, and the date of a saved shipment can be changed with a reason.
const db = await database()
const admin = '11111111-1111-1111-1111-111111111111'
const staff = '22222222-2222-2222-2222-222222222222'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows
const as = async (id, role) => {
  await db.exec('reset role')
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  if (role) await db.exec(`set role ${role}`)
}

const body = extra => ({
  status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
  customerId: 'c-1', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Synthetic test cargo', weightKg: 10, volumeCbm: 0, pcs: 1, shippingRate: 'USD 10 / KG',
  baseRate: 100, otherCharges: 0, discount: 0, totalAmount: 100, currency: 'USD',
  customerNameSnapshot: 'Synthetic Customer', customerPhoneSnapshot: '+255700000000', customerEmailSnapshot: '',
  pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: 100, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: 100,
  notes: '', createdBy: 'tester@example.test', ...extra,
})
const items = [{ itemNumber: 1, description: 'Box', quantity: 1, unit: 'BOX', sortOrder: 0 }]
const create = async extra => (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as r',
  [randomUUID(), JSON.stringify(body(extra)), JSON.stringify(items)]))[0].r.shipment
const changeDate = async (id, date, reason = 'Cargo received earlier', key = randomUUID()) => (await sql(
  'select public.change_shipment_date($1, $2, $3, $4::uuid) as r', [id, date, reason, key]))[0].r

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@example.test'),($2,'staff@example.test')`, [admin, staff])
  await sql("update public.staff_profiles set name='Asha Admin', role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set name='Juma Staff', role='Operations Staff',must_change_password=false,active=true where id=$1", [staff])
  await sql(`insert into public.customers(id,name,created_at,updated_at) values ('c-1','Synthetic Customer',current_date::text,current_date::text)`)
  const today = (await sql('select public.business_today() as d'))[0].d
  const past = (await sql("select to_char(public.business_today()::date - 20, 'YYYY-MM-DD') as d"))[0].d
  const future = (await sql("select to_char(public.business_today()::date + 1, 'YYYY-MM-DD') as d"))[0].d

  await as(staff, 'authenticated')
  const normal = await create({})
  assert.equal(normal.created_at, today)
  pass('without a date a shipment is dated today, as before')

  const backdated = await create({ shipmentDate: past })
  assert.equal(backdated.created_at, past)
  assert.equal(backdated.updated_at, today)
  assert.match(backdated.tracking_number, new RegExp(`^KML-SHP-${today.replaceAll('-', '')}-\\d{4}$`))
  assert.match(backdated.status_history[0].note, new RegExp(`dated ${past}, entered on ${today}`))
  assert.ok(backdated.invoice_finalized_at)
  pass('a shipment can be entered with an earlier date; numbers are still allocated today')

  await assert.rejects(() => create({ shipmentDate: future }), /cannot be in the future/)
  await assert.rejects(() => create({ shipmentDate: '2026-02-30' }), /must be a date/)
  await assert.rejects(() => create({ shipmentDate: '1999-12-31' }), /too far in the past/)
  pass('future, impossible and very old dates are refused')

  const key = randomUUID()
  const changed = await changeDate(normal.id, past, 'Received last week', key)
  assert.equal(changed.shipment.created_at, past)
  assert.equal(changed.shipment.invoice_revision, normal.invoice_revision)
  const replay = await changeDate(normal.id, past, 'Received last week', key)
  assert.equal(replay.shipment.created_at, past)
  const [log] = await sql("select actor_name, reason, before_snapshot->>'created_at' as before, result->'shipment'->>'created_at' as after from public.shipment_invoice_corrections where request_id=$1", [key])
  assert.deepEqual(log, { actor_name: 'Juma Staff', reason: 'Received last week', before: today, after: past })
  pass('any staff member can change a saved shipment date; who, why and before/after are kept, invoice not re-issued')

  await assert.rejects(() => changeDate(normal.id, past), /already has this date/)
  await assert.rejects(() => changeDate(normal.id, future), /cannot be in the future/)
  await assert.rejects(() => changeDate(normal.id, today, ' '), /reason/)
  await assert.rejects(() => changeDate(normal.id, today, 'Other', key), /different change/)
  pass('the same date, a future date, a missing reason or a reused request are refused')

  await as(null)
  await sql("update public.staff_profiles set permissions_mode='CUSTOM', permissions='{}'::text[] where id=$1", [staff])
  await as(staff, 'authenticated')
  await assert.rejects(() => changeDate(normal.id, today), /Edit shipments/)
  pass('staff without the "Edit shipments" permission cannot change the date')

  await as(null, 'anon')
  await assert.rejects(() => changeDate(normal.id, today), /permission denied/)
  pass('anonymous users cannot change shipment dates')

  console.log(`SUCCESS: ${checks} backdated shipment date checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
