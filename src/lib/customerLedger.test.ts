import test from 'node:test'
import assert from 'node:assert/strict'
import type { CargoExtraCharge, PaymentRecord, Shipment } from '../types'
import { customerAccountSummary, moneyReceived, openAdvances } from './customerAccount.ts'
import { currencyLedgers, formatBalance, ledgerEntriesByCustomer, ledgerSections, openInvoices } from './customerLedger.ts'

const shipment = (id: string, createdAt: string, totalAmount: number, amountPaid: number, extra: Partial<Shipment> = {}) =>
  ({ id, customerId: 'c1', trackingNumber: `SHP-${id}`, invoiceNumber: `INV-${id}`, createdAt, currency: 'USD', totalAmount, amountPaid, ...extra }) as Shipment
const payment = (shipmentId: string, date: string, amount: number, extra: Partial<PaymentRecord> = {}) =>
  ({ id: `${shipmentId}-${date}`, shipmentId, date, amount, currency: 'USD', method: 'Cash', receiptNumber: `RCP-${shipmentId}`, status: 'POSTED', ...extra }) as PaymentRecord
const charge = (shipmentId: string, chargeDate: string, amount: number, extra: Partial<CargoExtraCharge> = {}) =>
  ({ id: `${shipmentId}-${amount}`, shipmentId, chargeDate, amount, currency: 'USD', chargeType: 'pickup', direction: 'billable_to_customer', status: 'ACTIVE', ...extra }) as CargoExtraCharge

const shipments = [
  shipment('1', '2026-11-05', 100, 60), shipment('2', '2026-12-10', 200, 200),
  shipment('3', '2026-12-11', 5000, 0, { currency: 'TZS' }),
  shipment('4', '2026-12-12', 999, 0, { voidedAt: '2026-12-13' }), shipment('5', '2026-12-12', 70, 0, { customerId: 'c2' }),
]
const payments = [
  payment('1', '2026-11-20', 60), payment('2', '2026-12-15', 200),
  payment('1', '2026-12-16', 40, { status: 'REFUNDED' }), payment('4', '2026-12-16', 5),
]
const charges = [
  charge('1', '2026-12-02', 25), charge('1', '2026-12-02', 7, { status: 'DELETED' }), charge('1', '2026-12-02', 9, { direction: 'company_expense' }),
]
const entries = ledgerEntriesByCustomer(shipments, payments, charges).get('c1')!

test('the ledger runs in date order and ends at what the customer owes on their profile', () => {
  const [usd, tzs] = currencyLedgers(entries)
  assert.deepEqual(usd.entries.map(entry => [entry.date, entry.reference, entry.balance]), [
    ['2026-11-05', 'INV-1', 100], ['2026-11-20', 'RCP-1', 40], ['2026-12-02', 'INV-1', 65], ['2026-12-10', 'INV-2', 265], ['2026-12-15', 'RCP-2', 65],
  ])
  const owed = customerAccountSummary('c1', shipments, payments, charges).byCurrency
  assert.equal(usd.closing, owed.USD!.outstanding)
  assert.equal(tzs.closing, owed.TZS!.outstanding)
})

test('a period starts from the balance brought forward and stops at its last day', () => {
  const [usd] = currencyLedgers(entries, { from: '2026-12-01', to: '2026-12-10' })
  assert.deepEqual([usd.opening, usd.invoiced, usd.charges, usd.paid, usd.closing], [40, 200, 25, 0, 265])
  // Nothing happened in the period, but the balance is still carried.
  const [quiet] = currencyLedgers(entries, { from: '2026-11-25', to: '2026-11-30' })
  assert.deepEqual([quiet.opening, quiet.entries.length, quiet.closing], [40, 0, 40])
  assert.deepEqual(currencyLedgers(entries, { to: '2026-01-01' }), [])
})

test('unpaid invoices are those open on the last day, not today', () => {
  assert.deepEqual(openInvoices(entries, '2026-12-10').map(row => [row.invoiceNumber, row.balance]), [['INV-1', 65], ['INV-2', 200]])
  assert.deepEqual(openInvoices(entries).map(row => [row.invoiceNumber, row.balance]), [['INV-1', 65], ['INV-3', 5000]])
})

test('the table opens and closes with the balances, and Excel gets plain numbers', () => {
  const ledgers = currencyLedgers(entries, { from: '2026-12-01' })
  const [usd] = ledgerSections(ledgers, '2026-12-01')
  assert.deepEqual(usd.rows[0], ['2026-12-01', '', '', 'Balance brought forward', '', '', '$ 40.00'])
  assert.deepEqual(usd.rows.at(-1), ['', '', '', 'Closing balance', '$ 225.00', '$ 200.00', '$ 65.00'])
  assert.equal(ledgerSections(ledgers, '2026-12-01', true)[0].rows.at(-1)!.at(-1), '65.00')
  // A customer with nothing yet still gets a table (and a downloadable report).
  assert.deepEqual(ledgerSections([]).map(section => section.rows), [[]])
})

test('money paid ahead is shown as a credit', () => {
  assert.equal(formatBalance(-12.5, 'USD'), '$ 12.50 CR')
  assert.equal(formatBalance(0, 'USD'), '$ 0.00')
})

test('an advance is credit without an invoice, and using it moves no new money', () => {
  const advance = payment('', '2026-12-01', 100, { id: 'adv', kind: 'ADVANCE', customerId: 'c1', shipmentId: undefined, receiptNumber: 'RCP-A' })
  const used = payment('3', '2026-12-20', 2600, { id: 'use', kind: 'FROM_ADVANCE', customerId: 'c1', advancePaymentId: 'adv', currency: 'TZS', receivedAmount: 1, receivedCurrency: 'USD', receivedRate: 2600, receiptNumber: 'RCP-U' })
  const all = [...payments, advance, used]
  const own = ledgerEntriesByCustomer(shipments, all, charges).get('c1')!
  const [usd, tzs] = currencyLedgers(own)
  assert.equal(usd.closing, 65 - 99)
  assert.equal(usd.paid, 260 + 99)
  assert.equal(tzs.closing, 2400)
  assert.deepEqual(openInvoices(own).map(row => [row.invoiceNumber, row.balance]), [['INV-1', 65], ['INV-3', 2400]])
  assert.deepEqual(openAdvances('c1', all).map(row => row.left), [99])
  assert.equal(moneyReceived(used), null)
  assert.deepEqual(moneyReceived({ ...used, kind: 'PAYMENT' }), { amount: 1, currency: 'USD' })
})
