import assert from 'node:assert/strict'
import test from 'node:test'
import type { CargoExtraCharge, Customer, PaymentRecord, Shipment } from '../types/index.ts'
import { dashboardStats, daysBetween } from './dashboardStats.ts'

const STATUSES = ['RECEIVED', 'PACKED', 'DISPATCHED', 'ON_TRANSIT', 'IN_CUSTOMS', 'ARRIVED', 'DELIVERED'] as const

const shipment = (id: string, overrides: Partial<Shipment> = {}): Shipment => ({
  id, trackingNumber: `KML-SHP-${id}`, status: 'RECEIVED', shipmentType: 'Air Cargo', cargoCategory: 'General Cargo' as Shipment['cargoCategory'],
  serviceType: 'Door to Door' as Shipment['serviceType'], customerId: 'c1', origin: 'Dubai', destination: 'Tanzania', destinationCity: 'Dar es Salaam',
  description: 'Cargo', items: [], weightKg: 10, volumeCbm: 0.5, pcs: 2, shippingRate: '', baseRate: 0, otherCharges: 0, discount: 0,
  totalAmount: 100, amountPaid: 0, currency: 'USD', rateOverridden: false, baseCurrency: 'USD', statusHistory: [],
  createdAt: '2026-12-16', updatedAt: '2026-12-16', createdBy: 'u1', ...overrides,
})
const customer = (id: string, company: string): Customer => ({
  id, name: `${company} contact`, company, phone: '', email: '', address: '', city: 'Dar es Salaam', createdAt: '2026-12-01', updatedAt: '2026-12-01',
})
const payment = (id: string, date: string, amount: number, overrides: Partial<PaymentRecord> = {}): PaymentRecord => ({
  id, receiptNumber: `KML-RCP-${id}`, shipmentId: 'a', amount, currency: 'USD', method: 'Cash', date, createdAt: date, createdBy: 'u1', status: 'POSTED', ...overrides,
})
const charge = (shipmentId: string, amount: number): CargoExtraCharge => ({
  id: `ch-${shipmentId}`, shipmentId, chargeType: 'STORAGE' as CargoExtraCharge['chargeType'], direction: 'billable_to_customer', amount,
  currency: 'USD', chargeDate: '2026-12-02', status: 'ACTIVE', createdAt: '2026-12-02', updatedAt: '2026-12-02',
})

test('counts money still owed on delivered shipments, per currency, and skips voided ones', () => {
  const stats = dashboardStats({
    shipments: [
      shipment('a', { status: 'DELIVERED', amountPaid: 30 }),
      shipment('b', { customerId: 'c2', invoiceCurrency: 'TZS', invoiceAmount: 260000, usdToTzsRateUsed: 2600 }),
      shipment('c', { amountPaid: 100 }),
      shipment('v', { voidedAt: '2026-12-10' }),
    ],
    customers: [customer('c1', 'Alpha Traders'), customer('c2', 'Beta Ltd')],
    payments: [],
    extraCharges: [charge('a', 20)],
    statuses: STATUSES,
  }, '2026-12-16')
  assert.equal(stats.outstandingCount, 2)
  assert.deepEqual(stats.outstanding, { USD: 90, TZS: 260000 })
  assert.equal(stats.byStatus.DELIVERED, 1)
  assert.equal(stats.byStatus.RECEIVED, 2, 'voided shipment is not counted')
  assert.equal(stats.receivedToday, 3)
  assert.deepEqual(stats.topDebtors.map(d => d.name), ['Beta Ltd', 'Alpha Traders'], 'ranked by USD value (100 USD > 90 USD)')
})

test('collected today and this month use posted payments only', () => {
  const stats = dashboardStats({
    shipments: [], customers: [], extraCharges: [], statuses: STATUSES,
    payments: [
      payment('1', '2026-12-16', 50),
      payment('2', '2026-12-02', 25),
      payment('3', '2026-11-30', 99),
      payment('4', '2026-12-16', 70, { status: 'REFUNDED' }),
      payment('5', '2026-12-16', 1000, { currency: 'TZS' }),
    ],
  }, '2026-12-16')
  assert.deepEqual(stats.collectedToday, { USD: 50, TZS: 1000 })
  assert.deepEqual(stats.collectedThisMonth, { USD: 75, TZS: 1000 })
})

test('lists cargo that has waited two weeks or more, longest first', () => {
  const stats = dashboardStats({
    shipments: [
      shipment('old', { createdAt: '2026-11-20' }),
      shipment('new', { createdAt: '2026-12-10' }),
      shipment('arrived', { status: 'ARRIVED', createdAt: '2026-10-01', arrivedAt: '2026-12-01T09:00:00Z' }),
      shipment('moving', { status: 'ON_TRANSIT', createdAt: '2026-10-01' }),
    ],
    customers: [], payments: [], extraCharges: [], statuses: STATUSES,
  }, '2026-12-16')
  assert.deepEqual(stats.waitingLong.map(row => [row.shipment.id, row.days]), [['old', 26], ['arrived', 15]])
})

test('daysBetween works on dates and timestamps', () => {
  assert.equal(daysBetween('2026-12-01', '2026-12-16'), 15)
  assert.equal(daysBetween('2026-12-01T23:00:00Z', '2026-12-02'), 1)
  assert.equal(daysBetween('not a date', '2026-12-02'), 0)
})
