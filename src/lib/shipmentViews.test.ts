import test from 'node:test'
import assert from 'node:assert/strict'
import type { ShipmentStatus } from '../types'
import { SHIPMENT_VIEWS, shipmentInView } from './shipmentViews.ts'

const viewsOf = (status: ShipmentStatus, balance: number, extra: { isOnHold?: boolean; voidedAt?: string } = {}) =>
  SHIPMENT_VIEWS.map(view => view.value).filter(view => shipmentInView({ status, ...extra }, balance, view))

test('a moving shipment with money owed is in progress and not fully paid', () => {
  assert.deepEqual(viewsOf('ON_TRANSIT', 0.01), ['all', 'in-progress', 'not-fully-paid'])
})

test('arrived covers cargo at the destination until it is delivered', () => {
  assert.deepEqual(viewsOf('CUSTOMS_CLEARED', 0), ['all', 'in-progress', 'paid'])
  assert.deepEqual(viewsOf('ARRIVED', 0), ['all', 'in-progress', 'paid', 'arrived'])
  assert.deepEqual(viewsOf('OUT_FOR_DELIVERY', 0), ['all', 'in-progress', 'paid', 'arrived'])
})

test('a delivered shipment that is still owed stays under not fully paid', () => {
  assert.deepEqual(viewsOf('DELIVERED', 50), ['all', 'not-fully-paid'])
})

test('shipments on hold have their own view', () => {
  assert.deepEqual(viewsOf('RECEIVED', 0, { isOnHold: true }), ['all', 'in-progress', 'paid', 'on-hold'])
})

test('voided shipments only appear under all', () => {
  assert.deepEqual(viewsOf('ARRIVED', 50, { isOnHold: true, voidedAt: '2026-12-01' }), ['all'])
})
