import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 20261217090000_customer_combined_payment: one payment from a customer is
// spread over several unpaid invoices, oldest first, all-or-nothing.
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

const body = (customerId, amount, currency = 'USD') => ({
  status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
  customerId, origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Synthetic test cargo', weightKg: 10, volumeCbm: 0, pcs: 1, shippingRate: 'USD 10 / KG',
  baseRate: amount, otherCharges: 0, discount: 0, totalAmount: amount, currency,
  customerNameSnapshot: 'Synthetic Customer', customerPhoneSnapshot: '+255700000000', customerEmailSnapshot: '',
  pricingUnit: 'KG', standardRateUsd: 10, appliedRateUsd: 10, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: amount, selectedExchangeRate: 1, invoiceCurrency: currency, invoiceAmount: amount,
  notes: '', createdBy: 'tester@example.test',
  ...(currency === 'TZS' ? { baseAmountUsd: amount / 2600, usdToTzsRateUsed: 2600, usdToAedRateUsed: 3.6725, selectedExchangeRate: 2600, exchangeRateDate: '2026-12-09' } : {}),
})
const items = [{ itemNumber: 1, description: 'Box', quantity: 1, unit: 'BOX', sortOrder: 0 }]
const newShipment = async (customerId, amount, currency) => (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as r',
  [randomUUID(), JSON.stringify(body(customerId, amount, currency)), JSON.stringify(items)]))[0].r.shipment
const payCustomer = async (customerId, amount, currency = 'USD', key = randomUUID()) => (await sql(
  `select public.record_customer_payment($1, $2, $3, 'Bank Transfer', current_date, 'Combined', $4::uuid) as r`,
  [customerId, amount, currency, key]))[0].r
const paid = async id => Number((await sql('select amount_paid from public.shipments where id=$1', [id]))[0].amount_paid)

try {
  await sql(`insert into auth.users(id,email) values($1,'admin@example.test')`, [admin])
  await sql("update public.staff_profiles set name='Asha Admin', role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql(`insert into public.customers(id,name,created_at,updated_at) values
    ('c-1','Synthetic Customer One',current_date::text,current_date::text),
    ('c-2','Synthetic Customer Two',current_date::text,current_date::text)`)

  await as(admin, 'authenticated')
  const a = await newShipment('c-1', 100)
  const b = await newShipment('c-1', 200)
  const c = await newShipment('c-1', 300)
  const tzs = await newShipment('c-1', 50000, 'TZS')
  const other = await newShipment('c-2', 400)
  await sql(`select public.record_payment($1, 40, 'USD', 'Cash', current_date, 'deposit', $2::uuid)`, [a.id, randomUUID()])

  await assert.rejects(() => payCustomer('c-1', 561), /exceeds/)
  assert.equal(await paid(b.id), 0)
  pass('paying more than the customer owes in that currency is refused and nothing is saved')

  const partial = await payCustomer('c-1', 160)
  assert.equal(Number(partial.outstandingBefore), 560)
  assert.deepEqual(partial.allocations.map(row => [row.shipmentId, Number(row.amount)]), [[a.id, 60], [b.id, 100]])
  assert.equal(await paid(a.id), 100)
  assert.equal(await paid(b.id), 100)
  assert.equal(await paid(c.id), 0)
  const receipts = partial.allocations.map(row => row.payment.receipt_number)
  assert.equal(new Set(receipts).size, 2)
  assert.ok(receipts.every(number => /^KML-RCP-\d{8}-\d{4}$/.test(number)))
  pass('a part payment fills the oldest invoices first, with one numbered receipt per invoice')

  const key = randomUUID()
  const full = await payCustomer('c-1', 400, 'USD', key)
  assert.equal(Number(full.outstandingAfter), 0)
  assert.equal(await paid(b.id), 200)
  assert.equal(await paid(c.id), 300)
  assert.equal(await paid(other.id), 0)
  assert.equal(await paid(tzs.id), 0)
  pass('paying the full balance clears every USD invoice and leaves other currencies and customers alone')

  const replay = await payCustomer('c-1', 400, 'USD', key)
  assert.equal(replay.idempotentReplay, true)
  assert.equal((await sql("select count(*)::int as n from public.payment_records where shipment_id = any($1)", [[a.id, b.id, c.id]]))[0].n, 5)
  await assert.rejects(() => payCustomer('c-1', 10, 'USD', key), /different payment/)
  await assert.rejects(() => payCustomer('c-1', 1), /no unpaid USD/)
  pass('sending the same request twice does not pay twice')

  const tzsPay = await payCustomer('c-1', 50000, 'TZS')
  assert.equal(tzsPay.allocations.length, 1)
  assert.equal(await paid(tzs.id), 50000)
  const journals = (await sql(`select count(*)::int as n from public.payment_records where shipment_id=$1 and status='POSTED' and accounting_journal_entry_id is not null`, [tzs.id]))[0].n
  assert.equal(journals, 1)
  pass('each currency is paid separately and every payment is posted to the books')

  await as(null, 'anon')
  await assert.rejects(() => payCustomer('c-2', 10), /permission denied/)
  await assert.rejects(() => sql('select * from public.customer_payment_batches'), /permission denied/)
  pass('anonymous users cannot record or read combined payments')

  console.log(`SUCCESS: ${checks} combined customer payment checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
