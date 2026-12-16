import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

// Per-piece pricing (e.g. phones) and Storage by location (Dubai / in transit / Dar es Salaam).
const db = await database()
const admin = '11111111-1111-1111-1111-111111111111'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows
const as = async (id, role = 'authenticated') => {
  await db.exec('reset role')
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  if (role) await db.exec(`set role ${role}`)
}

const shipment = (changes = {}) => ({
  status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
  customerId: '', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Clothes, Phones', weightKg: 10, volumeCbm: 0, pcs: 7, shippingRate: 'USD 12 / KG',
  baseRate: 220, otherCharges: 0, discount: 0, totalAmount: 220, currency: 'USD',
  customerNameSnapshot: 'Synthetic Customer', customerPhoneSnapshot: '', customerEmailSnapshot: '',
  pricingUnit: 'KG', standardRateUsd: 12, appliedRateUsd: 12, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: 220, selectedExchangeRate: 1, invoiceCurrency: 'USD', invoiceAmount: 220,
  notes: '', createdBy: 'tester@example.test', ...changes,
})
const mixed = [
  { itemNumber: 1, description: 'Clothes', quantity: 2, unit: 'BAG', sortOrder: 0, chargeBasis: 'MEASUREMENT' },
  { itemNumber: 2, description: 'Phones', quantity: 5, unit: 'PCS', sortOrder: 1, chargeBasis: 'PER_ITEM', unitPriceUsd: 20 },
]
const create = async (body = shipment(), cargo = mixed) =>
  (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as r',
    [randomUUID(), JSON.stringify(body), JSON.stringify(cargo)]))[0].r.shipment
const correct = async (id, changes, revision) =>
  (await sql('select public.correct_shipment_invoice($1, $2::jsonb, $3, $4, $5::uuid) as r',
    [id, JSON.stringify(changes), 'Price per phone corrected', revision, randomUUID()]))[0].r.shipment
const located = async (location = null) =>
  sql('select * from public.search_inventory(null, null, null, null, false, 100, 0, $1)', [location])

try {
  await sql("insert into auth.users(id,email) values($1,'admin@example.test')", [admin])
  await sql("update public.staff_profiles set role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await as(admin)

  const created = await create()
  assert.equal(Number(created.base_amount_usd), 220)
  assert.equal(Number(created.per_item_amount_usd), 100)
  const phones = created.shipment_items.find(item => item.description === 'Phones')
  const clothes = created.shipment_items.find(item => item.description === 'Clothes')
  assert.equal(phones.charge_basis, 'PER_ITEM')
  assert.equal(Number(phones.unit_price_usd), 20)
  assert.equal(Number(phones.line_amount_usd), 100)
  assert.equal(clothes.charge_basis, 'MEASUREMENT')
  assert.equal(clothes.unit_price_usd, null)
  assert.equal(clothes.line_amount_usd, null)
  pass('mixed shipment: 10 kg x USD 12 + 5 phones x USD 20 = USD 220, stored per item')

  const phonesOnly = await create(
    shipment({ weightKg: 0, baseAmountUsd: 150, invoiceAmount: 150, totalAmount: 150, baseRate: 150 }),
    [{ itemNumber: 1, description: 'Phones', quantity: 3, unit: 'PCS', chargeBasis: 'PER_ITEM', unitPriceUsd: 50 }],
  )
  assert.equal(Number(phonesOnly.base_amount_usd), 150)
  assert.equal(Number(phonesOnly.weight_kg), 0)
  pass('a shipment charged only per piece needs no weight')

  await assert.rejects(() => create(shipment({ baseAmountUsd: 120, invoiceAmount: 120 })), /does not match/)
  await assert.rejects(() => create(shipment(), [{ ...mixed[1], unitPriceUsd: 0 }]), /price per piece/)
  await assert.rejects(() => create(shipment(), [{ ...mixed[1], chargeBasis: 'PER_BOX' }]), /charge basis/)
  pass('server rejects a wrong total, a missing price per piece and unknown charge bases')

  await as(admin, 'authenticated')
  await assert.rejects(() => sql('update public.shipment_items set unit_price_usd = 1 where id = $1', [phones.id]), /immutable/)
  await assert.rejects(() => sql('update public.shipments set per_item_amount_usd = 1 where id = $1', [created.id]), /Edit Shipment/)
  pass('per-piece prices on a finalized invoice cannot be changed directly')

  const form = {
    customerName: 'Synthetic Customer', customerPhone: '', customerEmail: '', origin: 'Dubai, UAE',
    destination: 'Tanzania', destinationCity: 'Dar es Salaam', description: 'Clothes, Phones', notes: '',
    measurement: '10', rateUsd: '12', currency: 'USD', exchangeRate: '1', exchangeRateDate: '',
    otherCharges: '0', discount: '0', discountReason: '',
    items: [{ id: clothes.id, description: 'Clothes' }, { id: phones.id, description: 'Phones', unitPriceUsd: '25' }],
  }
  const corrected = await correct(created.id, form, 1)
  assert.equal(Number(corrected.per_item_amount_usd), 125)
  assert.equal(Number(corrected.base_amount_usd), 245)
  assert.equal(Number(corrected.invoice_amount), 245)
  assert.equal(Number(corrected.shipment_items.find(item => item.id === phones.id).line_amount_usd), 125)
  pass('Edit Shipment can correct the price per piece and the invoice is recalculated')

  await assert.rejects(() => correct(created.id, { ...form, items: [{ id: clothes.id, description: 'Clothes', unitPriceUsd: '5' }, form.items[1]] }, 2), /price per piece/)
  const zeroWeight = await correct(created.id, { ...form, measurement: '0' }, 2)
  assert.equal(Number(zeroWeight.invoice_amount), 125)
  pass('a per-piece price cannot be set on a weight item; weight may be zero when pieces are charged')

  // Storage by location.
  let rows = await located()
  assert.ok(rows.every(row => Number(row.dubai_quantity) === Number(row.total_quantity)))
  assert.equal((await located('DAR')).length, 0)
  await as(null, null)
  await sql("select set_config('app.status_transition_authorized', 'true', false)")
  await sql("update public.shipments set status = 'ON_TRANSIT' where id = $1", [created.id])
  await sql("update public.shipments set status = 'ARRIVED' where id = $1", [phonesOnly.id])
  await as(admin)
  const transit = await located('IN_TRANSIT')
  assert.deepEqual(transit.map(row => row.shipment_id).sort(), [created.id, created.id])
  const dar = await located('DAR')
  assert.equal(dar.length, 1)
  assert.equal(dar[0].shipment_id, phonesOnly.id)
  assert.equal(Number(dar[0].dar_quantity), 3)
  assert.equal(Number(dar[0].dubai_quantity), 0)
  assert.equal((await located('DUBAI')).length, 0)
  const summary = Object.fromEntries((await sql('select * from public.inventory_location_summary()')).map(row => [row.location, row]))
  assert.equal(Number(summary.DAR.shipment_count), 1)
  assert.equal(Number(summary.DAR.quantity), 3)
  assert.equal(Number(summary.IN_TRANSIT.item_count), 2)
  assert.equal(Number(summary.DUBAI.item_count), 0)
  await assert.rejects(() => located('NAIROBI'), /Unsupported location/)
  pass('Storage reports and filters cargo by Dubai, in transit and Dar es Salaam')

  await as(null, 'anon')
  await assert.rejects(() => sql('select * from public.inventory_location_summary()'), /permission denied|staff session/)
  await assert.rejects(() => sql('select * from public.inventory_item_locations()'), /permission denied/)
  await as(admin)
  await assert.rejects(() => sql('select * from public.inventory_item_locations()'), /permission denied/)
  pass('location data is for active staff only; the internal helper is not callable')

  await as(null, null)
  const repo = path.resolve(import.meta.dirname, '../..')
  await db.exec(await fs.readFile(path.join(repo, 'supabase/migrations/20261209090000_per_item_pricing_and_storage_locations.sql'), 'utf8'))
  pass('migration is repeatable')

  console.log(`\n${checks} per-item pricing and storage location checks passed.`)
} catch (error) {
  console.error('FAIL:', error)
  process.exitCode = 1
} finally {
  await db.close()
}
