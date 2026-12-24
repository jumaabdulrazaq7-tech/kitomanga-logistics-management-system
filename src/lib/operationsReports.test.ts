import test from 'node:test'
import assert from 'node:assert/strict'
import type { Customer, Shipment, ShipmentStatus, StatusEvent } from '../types'
import {
  cargoDates, cargoInHandSections, cargoMovement, customerCargoSections, destinationSections, missingWeightSections,
  movementSections, periodLabel, periodStart, receivedInRange, transitSections,
} from './operationsReports.ts'
import { reportFileName, sectionsToCsv } from './reportSection.ts'

const event = (status: ShipmentStatus, timestamp: string, eventType: StatusEvent['eventType'] = 'STATUS'): StatusEvent => ({ status, timestamp, eventType })
let next = 1
const shipment = (overrides: Partial<Shipment>): Shipment => ({
  id: `s${next}`, trackingNumber: `KML-SHP-${next++}`, status: 'RECEIVED', shipmentType: 'Air Cargo', customerId: 'c1',
  destinationCity: 'Dar es Salaam', weightKg: 10, volumeCbm: 0, pcs: 1, createdAt: '2026-12-08', statusHistory: [], ...overrides,
} as Shipment)
const customers = [{ id: 'c1', name: 'Asha', company: '' }, { id: 'c2', name: 'Juma', company: 'Juma Traders' }] as Customer[]

test('weeks start on Monday and months on the first', () => {
  assert.equal(periodStart('2026-12-24', 'week'), '2026-12-21')
  assert.equal(periodStart('2026-12-27', 'week'), '2026-12-21')
  assert.equal(periodStart('2026-12-21', 'week'), '2026-12-21')
  assert.equal(periodStart('2027-01-01', 'week'), '2026-12-28')
  assert.equal(periodStart('2026-12-24', 'month'), '2026-12-01')
  assert.equal(periodLabel('2026-12-28', 'week'), '28 Dec 2026 – 03 Jan 2027')
  assert.equal(periodLabel('2026-12-01', 'month'), 'Dec 2026')
})

test('dates follow the company time zone', () => {
  // 22:34 UTC on the 19th is already the 20th in Dubai.
  const dates = cargoDates(shipment({ status: 'DISPATCHED', statusHistory: [event('DISPATCHED', '2026-12-19T22:34:01.604613+00:00')] }))
  assert.equal(dates.shipped, '2026-12-20')
  assert.equal(cargoDates(shipment({ status: 'DISPATCHED', dispatchedAt: '2026-12-19 22:34:01.604613+00' })).shipped, '2026-12-20')
})

test('cargo marked Arrived without Dispatched still counts as shipped', () => {
  const dates = cargoDates(shipment({ status: 'ARRIVED', statusHistory: [event('RECEIVED', '2026-12-08T08:00:00Z'), event('ARRIVED', '2026-12-15T08:00:00Z')] }))
  assert.equal(dates.shipped, '2026-12-15')
  assert.equal(dates.arrived, '2026-12-15')
  assert.equal(dates.shippedRecorded, false)
})

test('a status corrected back is no longer shipped, and only the last dispatch counts', () => {
  const back = [event('DISPATCHED', '2026-12-10T08:00:00Z'), event('RECEIVED', '2026-12-11T08:00:00Z')]
  assert.equal(cargoDates(shipment({ status: 'RECEIVED', dispatchedAt: '2026-12-10T08:00:00Z', statusHistory: back })).shipped, undefined)
  const again = [...back, event('DISPATCHED', '2026-12-20T08:00:00Z'), event('ON_TRANSIT', '2026-12-21T08:00:00Z')]
  assert.equal(cargoDates(shipment({ status: 'ON_TRANSIT', statusHistory: again })).shipped, '2026-12-20')
})

test('hold events do not count as steps', () => {
  const history = [event('RECEIVED', '2026-12-08T08:00:00Z'), event('DISPATCHED', '2026-12-10T08:00:00Z'), event('RECEIVED', '2026-12-11T08:00:00Z', 'HOLD_APPLIED')]
  assert.equal(cargoDates(shipment({ status: 'DISPATCHED', statusHistory: history })).shipped, '2026-12-10')
})

const moved = [
  shipment({ weightKg: 12.5, createdAt: '2026-12-08', status: 'DISPATCHED', statusHistory: [event('DISPATCHED', '2026-12-22T08:00:00Z')] }),
  shipment({ weightKg: 7.25, createdAt: '2026-12-22' }),
  shipment({ weightKg: 300, volumeCbm: 1.2345, createdAt: '2026-12-23', shipmentType: 'Sea Cargo', customerId: 'c2' }),
]

test('each step is counted in its own period and quiet weeks are listed', () => {
  const { periods, total } = cargoMovement(moved, 'week')
  assert.deepEqual(periods.map(period => period.start), ['2026-12-07', '2026-12-14', '2026-12-21'])
  assert.deepEqual(periods.map(period => period.totals.received.kg), [12.5, 0, 307.25])
  assert.deepEqual(periods.map(period => period.totals.shipped.kg), [0, 0, 12.5])
  assert.equal(total.received.kg, 319.75)
  assert.equal(total.received.shipments, 3)
})

test('the date range applies to the date of each step', () => {
  const { total } = cargoMovement(moved, 'month', { from: '2026-12-20', to: '2026-12-22' })
  assert.equal(total.received.kg, 7.25)
  assert.equal(total.shipped.kg, 12.5)
  assert.equal(receivedInRange(moved, { from: '2026-12-22' }).length, 2)
})

test('months are listed one after the other across a year end', () => {
  const { periods } = cargoMovement([shipment({ createdAt: '2026-11-30' }), shipment({ createdAt: '2027-02-28' })], 'month')
  assert.deepEqual(periods.map(period => period.label), ['Nov 2026', 'Dec 2026', 'Jan 2027', 'Feb 2027'])
})

test('movement tables end in a total and show CBM and methods only when used', () => {
  const sections = movementSections(moved, 'week')
  assert.deepEqual(sections.map(section => section.title), ['Weight (kg)', 'Number of shipments', 'Volume (CBM)', 'Air and sea (kg)'])
  assert.deepEqual(sections[0].rows.at(-1), ['Total', '319.75', '12.5', '0', '0'])
  assert.equal(movementSections([moved[1]], 'week').length, 2)
  assert.deepEqual(movementSections([], 'week')[0].rows, [])
})

test('customers are ranked by kg with their share', () => {
  const [section] = customerCargoSections(moved, customers)
  assert.deepEqual(section.rows[0], ['Juma Traders', '1', '1', '300', '1.2345', '93.8%'])
  assert.equal(section.rows[1][0], 'Asha')
  assert.equal(section.rows[1][1], '2')
})

test('the same city typed differently is one destination', () => {
  const [section] = destinationSections([shipment({ destinationCity: 'singida' }), shipment({ destinationCity: 'Singida ' })])
  assert.deepEqual(section.rows.map(row => [row[0], row[1]]), [['Singida', '2'], ['Total', '2']])
})

test('transit time leaves out skipped steps', () => {
  const full = shipment({ status: 'DELIVERED', createdAt: '2026-12-01', deliveredAt: '2026-12-12T08:00:00Z', statusHistory: [event('DISPATCHED', '2026-12-03T08:00:00Z'), event('ARRIVED', '2026-12-08T08:00:00Z'), event('DELIVERED', '2026-12-12T08:00:00Z')] })
  const skipped = shipment({ status: 'ARRIVED', createdAt: '2026-12-01', statusHistory: [event('ARRIVED', '2026-12-11T08:00:00Z')] })
  assert.deepEqual(transitSections([full, skipped])[0].rows, [
    ['Received to shipped', '1', '2', '2', '2'],
    ['Shipped to arrived', '1', '5', '5', '5'],
    ['Arrived to delivered', '1', '4', '4', '4'],
    ['Received to arrived (whole trip)', '2', '8.5', '7', '10'],
  ])
})

test('cargo not delivered leaves out delivered shipments and lists long waits', () => {
  const [byStatus, late] = cargoInHandSections([...moved, shipment({ status: 'DELIVERED' })], customers, '2026-12-24')
  assert.deepEqual(byStatus.rows.at(-1)?.slice(0, 2), ['Total', '3'])
  assert.equal(late.rows.length, 1)
  assert.equal(late.rows[0][4], '16')
})

test('shipments without kg are listed', () => {
  assert.equal(missingWeightSections([...moved, shipment({ weightKg: 0 })], customers)[0].rows.length, 1)
})

test('CSV holds every table and file names are safe', () => {
  assert.equal(sectionsToCsv([{ title: 'A', headers: ['x'], rows: [['1,5']] }, { headers: ['y'], rows: [] }]), 'A\r\nx\r\n"1,5"\r\n\r\ny')
  assert.equal(reportFileName('Revenue AIR / SEA', '2026-12-24'), 'Revenue-AIR-SEA-2026-12-24')
  assert.equal(reportFileName('Cargo Moved (Weekly)', '2026-12-24'), 'Cargo-Moved-Weekly-2026-12-24')
})
