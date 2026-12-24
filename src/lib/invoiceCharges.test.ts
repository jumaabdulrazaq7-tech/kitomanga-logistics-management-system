import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chargeInInvoiceCurrency, emptyInvoiceCharge, filledInvoiceCharges, invoiceChargesError, invoiceChargesToSave,
  invoiceChargesTotal, parseInvoiceCharges, type InvoiceChargeLine,
} from './invoiceCharges.ts'

const rates = { usdToTzs: 2600, usdToAed: 3.6725 }
const line = (patch: Partial<InvoiceChargeLine>): InvoiceChargeLine => ({ ...emptyInvoiceCharge('k1', 'USD'), label: 'Transport', amount: '10', ...patch })

test('a charge in the invoice currency is billed exactly as typed', () => {
  assert.equal(chargeInInvoiceCurrency(line({ amount: '15.5' }), 'USD', {}), 15.5)
  assert.equal(chargeInInvoiceCurrency(line({ amount: '50000', currency: 'TZS' }), 'TZS', {}), 50000)
})

test('a charge in another currency is converted at the invoice rate', () => {
  assert.equal(chargeInInvoiceCurrency(line({ amount: '52000', currency: 'TZS' }), 'USD', rates), 20)
  assert.equal(chargeInInvoiceCurrency(line({ amount: '10' }), 'TZS', rates), 26000)
  assert.equal(chargeInInvoiceCurrency(line({ amount: '10' }), 'AED', rates), 36.73)
})

test('untouched lines are ignored, incomplete lines are refused', () => {
  const blank = emptyInvoiceCharge('k2', 'USD')
  assert.equal(filledInvoiceCharges([blank, line({})]).length, 1)
  assert.equal(invoiceChargesError([blank], 'USD', rates), null)
  assert.match(invoiceChargesError([line({ label: ' ' })], 'USD', rates)!, /name/)
  assert.match(invoiceChargesError([line({ amount: '0' })], 'USD', rates)!, /greater than zero/)
  assert.match(invoiceChargesError([line({ amount: '1', currency: 'TZS' })], 'USD', rates)!, /greater than zero/)
  assert.match(invoiceChargesError([line({ currency: 'TZS' })], 'USD', {})!, /rate for TZS/)
  assert.match(invoiceChargesError([line({})], 'AED', {})!, /rate for AED/)
})

test('totals and saved rows are in the invoice currency and keep the typed amount', () => {
  const lines = [line({}), line({ id: 'k2', chargeType: 'pickup', label: 'ignored', amount: '52000', currency: 'TZS' })]
  assert.equal(invoiceChargesTotal(lines, 'USD', rates), 30)
  const saved = invoiceChargesToSave(lines, 'USD', rates, '2026-12-24')
  assert.deepEqual(saved.map(row => [row.customLabel, row.amount, row.currency, row.note, row.idempotencyKey]), [
    ['Transport', 10, 'USD', undefined, 'k1'],
    [undefined, 20, 'USD', 'Entered as TZS 52000', 'k2'],
  ])
})

test('charges in a stored draft are read defensively', () => {
  assert.deepEqual(parseInvoiceCharges(undefined), [])
  assert.deepEqual(parseInvoiceCharges([line({}), null, { id: 'x', chargeType: 'supplier_payment', currency: 'USD' }]), [line({})])
})
