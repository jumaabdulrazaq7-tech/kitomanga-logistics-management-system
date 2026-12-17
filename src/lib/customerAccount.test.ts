import assert from 'node:assert/strict'
import test from 'node:test'
import type { CargoExtraCharge, PaymentRecord, Shipment } from '../types/index.ts'
import { allocateOldestFirst, customerAccountSummary } from './customerAccount.ts'

const shipment = (id: string, overrides: Partial<Shipment> = {}): Shipment => ({
  id, trackingNumber: `KML-SHP-${id}`, status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo' as Shipment['cargoCategory'],
  serviceType: 'Door to Door' as Shipment['serviceType'], customerId: 'c1', origin: 'Dubai', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Cargo', items: [], weightKg: 10, volumeCbm: 0.5, pcs: 2, shippingRate: '', baseRate: 0, otherCharges: 0, discount: 0,
  totalAmount: 100, amountPaid: 0, currency: 'USD', rateOverridden: false, baseCurrency: 'USD', statusHistory: [],
  createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', createdBy: 'u1', ...overrides,
})

const payment = (id: string, shipmentId: string | undefined, date: string, overrides: Partial<PaymentRecord> = {}): PaymentRecord => ({
  id, receiptNumber: `KML-RCP-${id}`, shipmentId, amount: 10, currency: 'USD', method: 'Cash', date, createdAt: date, createdBy: 'u1', ...overrides,
})

const charge = (shipmentId: string, amount: number, overrides: Partial<CargoExtraCharge> = {}): CargoExtraCharge => ({
  id: `ch-${shipmentId}-${amount}`, shipmentId, chargeType: 'STORAGE' as CargoExtraCharge['chargeType'], direction: 'billable_to_customer', amount,
  currency: 'USD', chargeDate: '2026-12-02', status: 'ACTIVE', createdAt: '2026-12-02', updatedAt: '2026-12-02', ...overrides,
})

test('totals what a customer owes per currency, including billable extra charges', () => {
  const summary = customerAccountSummary('c1', [
    shipment('a', { amountPaid: 40 }),
    shipment('b', { invoiceCurrency: 'TZS', invoiceAmount: 250000, amountPaid: 250000, status: 'DELIVERED', createdAt: '2026-12-05T00:00:00Z' }),
    shipment('other', { customerId: 'c2', amountPaid: 0 }),
  ], [], [charge('a', 20), charge('a', 99, { status: 'DELETED' }), charge('a', 5, { direction: 'company_expense' })])

  assert.equal(summary.shipmentCount, 2)
  assert.deepEqual(summary.byCurrency.USD, { invoiced: 120, paid: 40, outstanding: 80, credit: 0 })
  assert.deepEqual(summary.byCurrency.TZS, { invoiced: 250000, paid: 250000, outstanding: 0, credit: 0 })
  assert.equal(summary.unpaidShipmentCount, 1)
  assert.equal(summary.deliveredCount, 1)
  assert.equal(summary.activeCount, 1)
  assert.equal(summary.rows[0].shipment.id, 'b', 'newest shipment first')
  assert.equal(summary.lastShipmentAt, '2026-12-05T00:00:00Z')
  assert.equal(summary.firstShipmentAt, '2026-12-01T10:00:00Z')
})

test('leaves voided shipments out of totals and shows overpayment as credit', () => {
  const summary = customerAccountSummary('c1', [
    shipment('a', { voidedAt: '2026-12-03T00:00:00Z' }),
    shipment('b', { amountPaid: 130 }),
  ], [], [])
  assert.equal(summary.voidedCount, 1)
  assert.deepEqual(summary.byCurrency.USD, { invoiced: 100, paid: 130, outstanding: 0, credit: 30 })
  assert.equal(summary.totalWeightKg, 10)
})

test('last payment counts payments of deleted shipments but not voided ones', () => {
  const summary = customerAccountSummary('c1', [shipment('a')], [
    payment('1', 'a', '2026-12-02'),
    payment('2', undefined, '2026-12-09', { shipmentIdSnapshot: 'a' }),
    payment('3', 'a', '2026-12-10', { status: 'VOIDED' }),
    payment('4', 'zzz', '2026-12-11'),
  ], [])
  assert.equal(summary.lastPaymentAt, '2026-12-09')
})

test('a combined payment fills the oldest invoices first', () => {
  assert.deepEqual(allocateOldestFirst([60, 200, 300], 560), [60, 200, 300])
  assert.deepEqual(allocateOldestFirst([60, 200, 300], 160), [60, 100, 0])
  assert.deepEqual(allocateOldestFirst([0.1, 0.2], 0.3), [0.1, 0.2])
  assert.deepEqual(allocateOldestFirst([50], 0), [0])
})
