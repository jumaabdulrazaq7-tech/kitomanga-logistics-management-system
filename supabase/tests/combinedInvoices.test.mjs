import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 20261218090000_combined_customer_invoices: a customer's unpaid invoices are
// merged into one combined invoice, which can then be paid in one go.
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
const combine = async (customerId, currency = 'USD', ids = null, key = randomUUID(), due = null) => (await sql(
  'select public.create_combined_invoice($1, $2, $3::text[], current_date, $4::date, $5, $6::uuid) as r',
  [customerId, currency, ids, due, 'Please pay by month end', key]))[0].r
const payInvoice = async (id, amount, key = randomUUID()) => (await sql(
  `select public.record_combined_invoice_payment($1::uuid, $2, 'Bank Transfer', current_date, 'Combined', $3::uuid) as r`,
  [id, amount, key]))[0].r
const paid = async id => Number((await sql('select amount_paid from public.shipments where id=$1', [id]))[0].amount_paid)
const status = async id => (await sql('select status from public.combined_invoices where id=$1', [id]))[0].status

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

  const key = randomUUID()
  const all = await combine('c-1', 'USD', null, key)
  assert.match(all.invoice_number, /^KML-INV-C-\d{8}-0001$/)
  assert.deepEqual(all.shipment_ids, [a.id, b.id, c.id])
  assert.equal(Number(all.total_due), 560)
  assert.equal(Number(all.total_invoiced), 600)
  assert.equal(Number(all.total_paid), 40)
  assert.deepEqual(all.lines.map(line => [line.trackingNumber, Number(line.balance)]), [[a.tracking_number, 60], [b.tracking_number, 200], [c.tracking_number, 300]])
  assert.equal(all.status, 'ACTIVE')
  pass('all unpaid USD invoices of the customer merge into one numbered invoice for the whole debt')

  const replay = await combine('c-1', 'USD', null, key)
  assert.equal(replay.idempotentReplay, true)
  assert.equal(replay.id, all.id)
  assert.equal((await sql('select count(*)::int n from public.combined_invoices'))[0].n, 1)
  pass('sending the same request twice issues only one invoice')

  await assert.rejects(() => combine('c-1', 'USD', [a.id, other.id]), /not an unpaid USD invoice/)
  await assert.rejects(() => combine('c-1', 'USD', [tzs.id]), /not an unpaid USD invoice/)
  await assert.rejects(() => combine('c-2', 'TZS'), /no unpaid TZS/)
  await assert.rejects(() => combine('c-1', 'USD', null, randomUUID(), '2000-01-01'), /due date/)
  pass("another customer's shipment, another currency or a bad due date is refused")

  const picked = await combine('c-1', 'USD', [b.id, c.id])
  assert.match(picked.invoice_number, /^KML-INV-C-\d{8}-0002$/)
  assert.equal(Number(picked.total_due), 500)
  assert.equal(await status(all.id), 'REPLACED')
  pass('picked invoices can be merged; the older combined invoice covering them is marked replaced')

  const part = await payInvoice(picked.id, 250)
  assert.deepEqual(part.allocations.map(row => [row.shipmentId, Number(row.amount)]), [[b.id, 200], [c.id, 50]])
  assert.equal(part.combinedInvoiceNumber, picked.invoice_number)
  assert.equal(await paid(a.id), 40)
  assert.ok(part.allocations.every(row => /^KML-RCP-\d{8}-\d{4}$/.test(row.payment.receipt_number)))
  assert.ok(part.allocations.every(row => row.payment.note.includes(picked.invoice_number)))
  pass('paying a combined invoice pays only its shipments, oldest first, one receipt each')

  await assert.rejects(() => payInvoice(picked.id, 251), /exceeds/)
  const payKey = randomUUID()
  const rest = await payInvoice(picked.id, 250, payKey)
  assert.equal(Number(rest.outstandingAfter), 0)
  assert.equal(await paid(c.id), 300)
  assert.equal((await payInvoice(picked.id, 250, payKey)).idempotentReplay, true)
  await assert.rejects(() => payInvoice(picked.id, 1), /fully paid/)
  const batch = (await sql('select combined_invoice_id from public.customer_payment_batches where idempotency_key=$1', [payKey]))[0]
  assert.equal(batch.combined_invoice_id, picked.id)
  pass('overpaying is refused, the rest clears the invoice and a repeated request does not pay twice')

  const tzsInvoice = await combine('c-1', 'TZS')
  const cancelled = await sql('select public.cancel_combined_invoice($1::uuid, $2) as r', [tzsInvoice.id, 'Wrong customer copy'])
  assert.equal(cancelled[0].r.status, 'CANCELLED')
  await assert.rejects(() => payInvoice(tzsInvoice.id, 100), /cancelled/)
  await assert.rejects(() => sql('select public.cancel_combined_invoice($1::uuid, $2)', [tzsInvoice.id, 'again']), /Only an active/)
  assert.equal(await paid(tzs.id), 0)
  pass('a combined invoice can be cancelled without touching the shipment invoices')

  await as(null, 'anon')
  await assert.rejects(() => combine('c-2'), /permission denied/)
  await assert.rejects(() => sql('select * from public.combined_invoices'), /permission denied/)
  pass('anonymous users cannot issue or read combined invoices')

  console.log(`SUCCESS: ${checks} combined invoice checks`)
} catch (error) { console.error('FAIL:', error.message, error.where || ''); process.exitCode = 1 }
finally { await db.close() }
