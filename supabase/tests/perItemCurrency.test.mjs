import { database } from './helpers/localPostgres.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

// Per-piece prices in USD, AED or TZS (20261209150000_per_item_price_currency.sql).
const db = await database()
const admin = '11111111-1111-1111-1111-111111111111'
let checks = 0
const pass = text => { checks++; console.log('PASS:', text) }
const sql = async (query, params = []) => (await db.query(query, params)).rows

const shipment = (changes = {}) => ({
  status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo', serviceType: 'Air Cargo',
  customerId: '', origin: 'Dubai, UAE', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Clothes, Phones', weightKg: 10, volumeCbm: 0, pcs: 4, shippingRate: 'USD 12 / KG',
  baseRate: 462000, otherCharges: 0, discount: 0, totalAmount: 462000, currency: 'TZS',
  customerNameSnapshot: 'Synthetic Customer', customerPhoneSnapshot: '', customerEmailSnapshot: '',
  pricingUnit: 'KG', standardRateUsd: 12, appliedRateUsd: 12, rateOverridden: false,
  baseCurrency: 'USD', baseAmountUsd: 177.69, usdToTzsRateUsed: 2600, usdToAedRateUsed: 3.6725,
  selectedExchangeRate: 2600, exchangeRateDate: '2026-12-09', invoiceCurrency: 'TZS', invoiceAmount: 462000,
  notes: '', createdBy: 'tester@example.test', ...changes,
})
const clothes = { itemNumber: 1, description: 'Clothes', quantity: 1, unit: 'BAG', chargeBasis: 'MEASUREMENT' }
const phonesTzs = { itemNumber: 2, description: 'Phones', quantity: 3, unit: 'PCS', chargeBasis: 'PER_ITEM', unitPrice: 50000, priceCurrency: 'TZS' }
const create = async (body, cargo) =>
  (await sql('select public.create_shipment($1::uuid, $2::jsonb, $3::jsonb) as r',
    [randomUUID(), JSON.stringify(body), JSON.stringify(cargo)]))[0].r.shipment

try {
  await sql("insert into auth.users(id,email) values($1,'admin@example.test')", [admin])
  await sql("update public.staff_profiles set role='Admin',must_change_password=false,active=true where id=$1", [admin])
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [admin])
  await db.exec('set role authenticated')

  // 10 kg x USD 12 = USD 120 -> TZS 312,000; 3 phones x TZS 50,000 = TZS 150,000 exactly.
  const tzs = await create(shipment(), [clothes, phonesTzs])
  const phone = tzs.shipment_items.find(item => item.description === 'Phones')
  assert.equal(phone.price_currency, 'TZS')
  assert.equal(Number(phone.unit_price), 50000)
  assert.equal(Number(phone.unit_price_usd), 19.230769)
  assert.equal(Number(phone.line_amount_usd), 57.69)
  assert.equal(Number(tzs.per_item_amount_usd), 57.69)
  assert.equal(Number(tzs.invoice_amount), 462000)
  pass('a TZS price on a TZS invoice is billed exactly; USD values use the TZS rate')

  // 2 phones x AED 100 = USD 54.46 -> TZS 141,596 on a TZS invoice.
  const aed = await create(shipment({ weightKg: 0, baseAmountUsd: 54.46, invoiceAmount: 141596, totalAmount: 141596, baseRate: 141596 }),
    [{ ...phonesTzs, itemNumber: 1, quantity: 2, unitPrice: 100, priceCurrency: 'AED' }])
  assert.equal(Number(aed.shipment_items[0].unit_price_usd), 27.229408)
  assert.equal(Number(aed.invoice_amount), 141596)
  pass('a Dirham price is converted through USD to the invoice currency')

  const usdInvoice = await create(
    shipment({ invoiceCurrency: 'USD', currency: 'USD', selectedExchangeRate: 1, invoiceAmount: 177.69, totalAmount: 177.69, baseRate: 177.69 }),
    [clothes, phonesTzs])
  assert.equal(Number(usdInvoice.invoice_amount), 177.69)
  pass('a TZS price on a USD invoice is billed at its USD value')

  await assert.rejects(() => create(shipment({ invoiceAmount: 462001 }), [clothes, phonesTzs]), /does not match/)
  await assert.rejects(() => create(shipment({ usdToAedRateUsed: null }), [clothes, { ...phonesTzs, priceCurrency: 'AED' }]), /exchange rate for AED/)
  await assert.rejects(() => create(shipment(), [clothes, { ...phonesTzs, priceCurrency: 'EUR' }]), /currency|check constraint|Unsupported/)
  pass('wrong invoice totals, missing exchange rates and other currencies are rejected')

  const form = {
    customerName: 'Synthetic Customer', customerPhone: '', customerEmail: '', origin: 'Dubai, UAE',
    destination: 'Tanzania', destinationCity: 'Dar es Salaam', description: 'Clothes, Phones', notes: '',
    measurement: '10', rateUsd: '12', currency: 'TZS', exchangeRate: '2600', exchangeRateDate: '2026-12-09',
    otherCharges: '0', discount: '0', discountReason: '',
    items: tzs.shipment_items.map(item => item.description === 'Phones'
      ? { id: item.id, description: 'Phones', unitPrice: '60000' } : { id: item.id, description: item.description }),
  }
  const corrected = (await sql('select public.correct_shipment_invoice($1, $2::jsonb, $3, $4, $5::uuid) as r',
    [tzs.id, JSON.stringify(form), 'Phone price corrected', 1, randomUUID()]))[0].r.shipment
  const correctedPhone = corrected.shipment_items.find(item => item.description === 'Phones')
  assert.equal(Number(correctedPhone.unit_price), 60000)
  assert.equal(correctedPhone.price_currency, 'TZS')
  assert.equal(Number(corrected.invoice_amount), 312000 + 180000)
  pass('Edit Shipment corrects a TZS price per piece in TZS')

  // Sea Cargo: 2 CBM x USD 300 = USD 600 -> TZS 1,560,000. Weight is recorded, not charged.
  const sea = await create(shipment({ shipmentType: 'Sea Cargo', serviceType: 'Sea Cargo', pricingUnit: 'CBM', weightKg: 0, volumeCbm: 2,
    shippingRate: 'USD 300 / CBM', standardRateUsd: 300, appliedRateUsd: 300, baseAmountUsd: 600,
    baseRate: 1560000, totalAmount: 1560000, invoiceAmount: 1560000 }), [clothes])
  const seaForm = { ...form, measurement: '2', rateUsd: '300', weightKg: '412.5',
    items: sea.shipment_items.map(item => ({ id: item.id, description: item.description })) }
  const seaCorrected = (await sql('select public.correct_shipment_invoice($1, $2::jsonb, $3, $4, $5::uuid) as r',
    [sea.id, JSON.stringify(seaForm), 'Weighed at the warehouse', 1, randomUUID()]))[0].r.shipment
  assert.equal(Number(seaCorrected.weight_kg), 412.5)
  assert.equal(Number(seaCorrected.volume_cbm), 2)
  assert.equal(Number(seaCorrected.invoice_amount), 1560000)
  await assert.rejects(() => sql('select public.correct_shipment_invoice($1, $2::jsonb, $3, $4, $5::uuid) as r',
    [sea.id, JSON.stringify({ ...seaForm, weightKg: '-1' }), 'Bad weight', 2, randomUUID()]), /Weight \(kg\)/)
  const airKept = (await sql('select public.correct_shipment_invoice($1, $2::jsonb, $3, $4, $5::uuid) as r',
    [tzs.id, JSON.stringify({ ...form, measurement: '11', weightKg: '999' }), 'Air weight corrected', 2, randomUUID()]))[0].r.shipment
  assert.equal(Number(airKept.weight_kg), 11)
  pass('Edit Shipment corrects Sea Cargo weight (kg) without changing the invoice; Air Cargo weight stays the charged kg')

  await db.exec('reset role')
  const repo = path.resolve(import.meta.dirname, '../..')
  await db.exec(await fs.readFile(path.join(repo, 'supabase/migrations/20261209150000_per_item_price_currency.sql'), 'utf8'))
  await db.exec(await fs.readFile(path.join(repo, 'supabase/migrations/20261214190000_edit_shipment_weight_kg.sql'), 'utf8'))
  pass('migration is repeatable')
  console.log(`\n${checks} per-piece currency checks passed.`)
} catch (error) {
  console.error('FAIL:', error)
  process.exitCode = 1
} finally {
  await db.close()
}
