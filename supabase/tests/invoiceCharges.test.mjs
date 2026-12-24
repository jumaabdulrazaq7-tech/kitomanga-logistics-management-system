import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 20261224210000_invoice_charges: several other charges on one invoice,
// all-or-nothing, on an existing shipment or together with a new one.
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

const body = {
  status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
  customerId: 'c-1', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Synthetic test cargo', weightKg: 10, volumeCbm: 0, pcs: 1, shippingRate: 'USD 10 / KG',
  baseRate: 100, otherCharges: 0, discount: 0, totalAmount: 100, currency: 'USD',
  customerNameSnapshot: 'Synthetic Customer', customerPhoneSnapshot: '+255700000000', customerEmailSnapshot: '',
  pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: 100, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: 100,
  notes: '', createdBy: 'tester@example.test',
}
const items = [{ itemNumber: 1, description: 'Box', quantity: 1, unit: 'BOX', sortOrder: 0 }]
const line = (amount, patch = {}) => ({ chargeType: 'other', customLabel: 'Transport', amount, currency: 'USD', chargeDate: '2026-12-20', idempotencyKey: randomUUID(), ...patch })
const add = async (id, lines) => (await sql('select public.add_invoice_charges($1, $2::jsonb) as r', [id, JSON.stringify(lines)]))[0].r
const create = async (key, lines) => (await sql('select public.create_shipment_with_charges($1::uuid, $2::jsonb, $3::jsonb, $4::jsonb) as r',
  [key, JSON.stringify(body), JSON.stringify(items), JSON.stringify(lines)]))[0].r
const count = async table => (await sql(`select count(*)::int as n from public.${table}`))[0].n

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@example.test'),($2,'staff@example.test')`, [admin, staff])
  await sql("update public.staff_profiles set name='Asha Admin', role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("update public.staff_profiles set name='Salim Staff', role='Operations Staff',must_change_password=false,active=true where id=$1", [staff])
  await sql(`insert into public.customers(id,name,created_at,updated_at) values('c-1','Synthetic Customer',current_date::text,current_date::text)`)
  await as(admin, 'authenticated')

  const key = randomUUID()
  const lines = [line(15), line(5.5, { chargeType: 'pickup', customLabel: null })]
  const created = await create(key, lines)
  const id = created.shipment.id
  assert.equal(created.charges.length, 2)
  assert.ok(created.charges.every(charge => charge.charge_direction === 'billable_to_customer' && charge.accounting_journal_entry_id))
  assert.equal(Number(created.shipment.invoice_amount), 100)
  pass('a shipment is created together with its billable charges, each posted to the books')

  const replay = await create(key, [line(99)])
  assert.equal(replay.shipment.id, id)
  assert.equal(replay.charges.length, 2)
  assert.equal(await count('cargo_extra_charges'), 2)
  pass('repeating the create request does not add the charges again')

  const before = await count('shipments')
  await assert.rejects(() => create(randomUUID(), [line(10), line(0)]), /greater than zero/)
  assert.equal(await count('shipments'), before)
  assert.equal(await count('cargo_extra_charges'), 2)
  pass('one bad charge leaves neither a shipment nor charges behind')

  const more = [line(20, { customLabel: 'Customs clearance' })]
  assert.equal((await add(id, more))[0].custom_label, 'Customs clearance')
  assert.equal((await add(id, more)).length, 1)
  assert.equal(await count('cargo_extra_charges'), 3)
  await sql(`select public.record_payment($1, 140.5, 'USD', 'Cash', current_date, null, $2::uuid)`, [id, randomUUID()])
  pass('charges are added to an existing invoice once, and the customer can pay the full new total')

  await assert.rejects(() => add(id, [line(5), line(5, { currency: 'TZS' })]), /currency must match/)
  await assert.rejects(() => add(id, [line(5, { customLabel: ' ' })]), /custom label/)
  await assert.rejects(() => add(id, []), /at least one/)
  const other = await create(randomUUID(), [line(1)])
  await assert.rejects(() => add(other.shipment.id, more), /already used/)
  assert.equal(await count('cargo_extra_charges'), 4)
  pass('wrong currency, missing name, empty list and reused keys are refused with nothing saved')

  await as(staff, 'authenticated')
  await assert.rejects(() => add(id, [line(5)]), /Manager or Admin/)
  await assert.rejects(() => create(randomUUID(), [line(5)]), /Manager or Admin/)
  await as(null, 'anon')
  await assert.rejects(() => add(id, [line(5)]), /permission denied/)
  pass('only a Manager or Admin can add charges')
  console.log(`${checks} invoice charge checks passed`)
} finally {
  await db.exec('reset role').catch(() => {})
  await db.close?.()
}
