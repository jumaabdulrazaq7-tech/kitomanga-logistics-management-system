import assert from 'node:assert/strict'
import test from 'node:test'
import { calculateBaseAmount, calculateCbm, convertUsd, invoiceAmountFor, itemLineAmountUsd, perItemAmountUsd, shipmentBaseAmountUsd, priceToUsd, withUsdPrices, invoiceAmountWithItems } from './pricing.ts'
import { findApplicableExchangeRate } from './exchangeRateService.ts'
import type { ExchangeRate } from '../types/index.ts'

const rates: ExchangeRate[] = [
  {
    id: 'rate-a', rateDate: '2026-08-07', baseCurrency: 'USD', usdToTzs: 2600,
    usdToAed: 3.6725, source: 'MANUAL', createdAt: '', updatedAt: '',
  },
  {
    id: 'rate-b', rateDate: '2026-08-08', baseCurrency: 'USD', usdToTzs: 2610,
    usdToAed: 3.6725, source: 'MANUAL', createdAt: '', updatedAt: '',
  },
]

test('Air Cargo: 20 KG x USD 10/KG is USD 200.00', () => {
  assert.equal(calculateBaseAmount('20', '10'), '200.00')
  assert.equal(invoiceAmountFor('200.00', 'TZS', '2600'), '520000')
})

test('Sea Cargo: 3 CBM x USD 300/CBM is USD 900.00', () => {
  assert.equal(calculateBaseAmount('3', '300'), '900.00')
  assert.equal(invoiceAmountFor('900.00', 'AED', undefined, '3.6725'), '3305.25')
})

test('decimal pricing rounds once at the currency boundary', () => {
  assert.equal(calculateBaseAmount('20.75', '9.125'), '189.34')
  assert.equal(convertUsd('189.34', '2600.125', 'TZS'), '492308')
})

test('CBM calculator supports dimensions and package count', () => {
  assert.equal(calculateCbm('100', '100', '100', '3'), '3.0000')
})

test('exact-rate policy does not silently use an older rate', () => {
  assert.equal(findApplicableExchangeRate(rates, '2026-08-09', 'REQUIRE_TODAY'), null)
})

test('carry-forward policy identifies the saved historical rate date', () => {
  const result = findApplicableExchangeRate(rates, '2026-08-09', 'LATEST_APPROVED')
  assert.equal(result?.rate.rateDate, '2026-08-08')
  assert.equal(result?.isCarryForward, true)
})

test('an old shipment snapshot is independent from later configured rates', () => {
  const shipmentA = {
    appliedRateUsd: 10,
    baseAmountUsd: calculateBaseAmount('20', '10'),
    exchangeRateDate: rates[0].rateDate,
    invoiceAmount: invoiceAmountFor('200', 'TZS', String(rates[0].usdToTzs)),
  }
  assert.deepEqual(shipmentA, {
    appliedRateUsd: 10,
    baseAmountUsd: '200.00',
    exchangeRateDate: '2026-08-07',
    invoiceAmount: '520000',
  })
  assert.equal(calculateBaseAmount('20', '12'), '240.00')
  assert.equal(invoiceAmountFor('240', 'TZS', String(rates[1].usdToTzs)), '626400')
})

test('items charged per piece: 5 phones x USD 20 is USD 100.00', () => {
  assert.equal(itemLineAmountUsd({ quantity: 5, chargeBasis: 'PER_ITEM', unitPriceUsd: 20 }), '100.00')
  assert.equal(itemLineAmountUsd({ quantity: 5, chargeBasis: 'MEASUREMENT', unitPriceUsd: 20 }), '0.00')
  assert.equal(itemLineAmountUsd({ quantity: 3, chargeBasis: 'PER_ITEM', unitPriceUsd: 0 }), '0.00')
  assert.equal(perItemAmountUsd([
    { quantity: 3, chargeBasis: 'PER_ITEM', unitPriceUsd: '33.335' },
    { quantity: 2, chargeBasis: 'PER_ITEM', unitPriceUsd: '0.105' },
    { quantity: 9 },
  ]), '100.22')
})

test('mixed shipment adds per-piece items to the weight charge', () => {
  const items = [{ quantity: 2 }, { quantity: 5, chargeBasis: 'PER_ITEM' as const, unitPriceUsd: 20 }]
  assert.equal(shipmentBaseAmountUsd('10', '12', items), '220.00')
  assert.equal(shipmentBaseAmountUsd('', '12', items), '100.00')
  assert.equal(shipmentBaseAmountUsd('0', '12', [{ quantity: 1 }]), '0.00')
})

test('per-piece prices in TZS or AED convert to USD like the database', () => {
  const rates = { usdToTzs: 2600, usdToAed: '3.6725' }
  assert.equal(priceToUsd(50000, 'TZS', rates), '19.230769')
  assert.equal(priceToUsd(100, 'AED', rates), '27.229408')
  assert.equal(priceToUsd(20, 'USD', rates), '20.000000')
  assert.equal(priceToUsd(100, 'AED', { usdToTzs: 2600 }), undefined)
})

test('a price in the invoice currency is billed exactly; others go through USD', () => {
  const rates = { usdToTzs: 2600, usdToAed: '3.6725' }
  const items = withUsdPrices([
    { quantity: 1 },
    { quantity: 3, chargeBasis: 'PER_ITEM' as const, unitPrice: 50000, priceCurrency: 'TZS' as const },
  ], rates)
  assert.equal(perItemAmountUsd(items), '57.69')
  assert.equal(invoiceAmountWithItems('120.00', items, 'TZS', 2600), '462000')
  assert.equal(invoiceAmountWithItems('120.00', items, 'USD', 1), '177.69')
  const aed = withUsdPrices([{ quantity: 2, chargeBasis: 'PER_ITEM' as const, unitPrice: 100, priceCurrency: 'AED' as const }], rates)
  assert.equal(invoiceAmountWithItems('0.00', aed, 'TZS', 2600), '141596')
  assert.equal(invoiceAmountWithItems('0.00', aed, 'AED', '3.6725'), '200.00')
})
