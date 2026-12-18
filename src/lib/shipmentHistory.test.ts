import assert from 'node:assert/strict'
import test from 'node:test'
import { buildShipmentHistory, correctionChanges } from './shipmentHistory.ts'

test('an edit lists only the fields that changed, with before and after', () => {
  const before = { weight_kg: '10.000', origin: 'Dubai', invoice_amount: 100, shipment_items: [{ id: 'a', description: 'Phones', unit_price: 20, price_currency: 'USD' }] }
  const after = { weight_kg: 12, origin: 'Dubai', invoice_amount: 120, shipment_items: [{ id: 'a', description: 'Phones', unit_price: 25, price_currency: 'USD' }] }
  assert.deepEqual(correctionChanges(before, after), [
    { field: 'Weight (KG)', before: '10', after: '12' },
    { field: 'Invoice total', before: '100', after: '120' },
    { field: 'Item 1 price per piece', before: 'USD 20', after: 'USD 25' },
  ])
})

test('history shows who changed status and who edited, newest first', () => {
  const entries = buildShipmentHistory(
    [
      { status: 'RECEIVED', timestamp: '2026-12-01T08:00:00Z', staff: 'Asha' },
      { status: 'DISPATCHED', previousStatus: 'RECEIVED', timestamp: '2026-12-03T08:00:00Z', staff: 'Juma', isCorrection: true, correctionReason: 'Packed offline' },
    ],
    [{ revision: 2, reason: 'Wrong weight', actor_name: 'Musa', created_at: '2026-12-02T08:00:00Z', before_snapshot: { weight_kg: 5 }, result: { shipment: { weight_kg: 6 } } }],
  )
  assert.deepEqual(entries.map(entry => [entry.kind, entry.by]), [['status', 'Juma'], ['edit', 'Musa'], ['status', 'Asha']])
  assert.equal(entries[0].reason, 'Packed offline')
  assert.match(entries[0].title, /→/)
  assert.deepEqual(entries[1].changes, [{ field: 'Weight (KG)', before: '5', after: '6' }])
})

test('hold and cancel events read as their own entries', () => {
  const [entry] = buildShipmentHistory([{ eventType: 'HOLD_APPLIED', status: 'ARRIVED', timestamp: '2026-12-04T08:00:00Z', staff: 'Asha', internalNote: 'Unpaid balance' }], [])
  assert.equal(entry.title, 'Put on hold')
  assert.equal(entry.reason, 'Unpaid balance')
})

test('a date-only change reads as "Shipment date changed"', () => {
  const [entry] = buildShipmentHistory([], [{ revision: 1, reason: 'Received last week', actor_name: 'Asha', created_at: '2026-12-18T08:00:00Z', before_snapshot: { created_at: '2026-12-18' }, result: { shipment: { created_at: '2026-12-10' } } }])
  assert.equal(entry.title, 'Shipment date changed')
  assert.deepEqual(entry.changes, [{ field: 'Shipment date', before: '2026-12-18', after: '2026-12-10' }])
})
