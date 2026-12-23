import test from 'node:test'
import assert from 'node:assert/strict'
import { isShipmentSort, sortShipments } from './shipmentSort.ts'
import type { ShipmentSort } from './shipmentSort.ts'

const rows = [
  { trackingNumber: 'KML-SHP-20261201-0002', createdAt: '2026-12-01', name: 'zawadi' },
  { trackingNumber: 'KML-SHP-20261220-0001', createdAt: '2026-12-20', name: 'Asha' },
  { trackingNumber: 'KML-SHP-20261201-0010', createdAt: '2026-12-01', name: 'Asha' },
  // Entered on 21 December with an earlier shipment date.
  { trackingNumber: 'KML-SHP-20261221-0001', createdAt: '2026-11-05', name: 'Baraka' },
]
const order = (sort: ShipmentSort) => sortShipments(rows, sort, row => row.name).map(row => row.trackingNumber.slice(8))

test('newest and oldest follow the shipment date, then the shipment number', () => {
  assert.deepEqual(order('newest'), ['20261220-0001', '20261201-0010', '20261201-0002', '20261221-0001'])
  assert.deepEqual(order('oldest'), ['20261221-0001', '20261201-0002', '20261201-0010', '20261220-0001'])
})

test('customer order ignores case and lists each customer newest first', () => {
  assert.deepEqual(order('customer-asc'), ['20261220-0001', '20261201-0010', '20261221-0001', '20261201-0002'])
  assert.deepEqual(order('customer-desc'), ['20261201-0002', '20261221-0001', '20261220-0001', '20261201-0010'])
})

test('an unknown remembered choice is rejected', () => {
  assert.equal(isShipmentSort('oldest'), true)
  assert.equal(isShipmentSort('price'), false)
})
