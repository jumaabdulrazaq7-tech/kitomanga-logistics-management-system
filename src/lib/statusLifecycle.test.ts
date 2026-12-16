import assert from 'node:assert/strict'
import test from 'node:test'
import { isCorrection, milestoneFor, nextShipmentStatus, statusChoices, statusSide, timelineState, validateStatusTransition } from './statusLifecycle.ts'

test('shipment lifecycle follows the seven required stages exactly', () => {
  assert.equal(nextShipmentStatus('RECEIVED'), 'PACKED')
  assert.equal(nextShipmentStatus('PACKED'), 'DISPATCHED')
  assert.equal(nextShipmentStatus('DISPATCHED'), 'ON_TRANSIT')
  assert.equal(nextShipmentStatus('ON_TRANSIT'), 'IN_CUSTOMS')
  assert.equal(nextShipmentStatus('IN_CUSTOMS'), 'ARRIVED')
  assert.equal(nextShipmentStatus('ARRIVED'), 'DELIVERED')
  assert.equal(nextShipmentStatus('DELIVERED'), null)
})

test('any staff member can skip a stage when they give a reason', () => {
  assert.ok(validateStatusTransition('RECEIVED', { status: 'DISPATCHED', location: 'Dubai' }, 'Staff').some(error => error.includes('Reason')))
  assert.deepEqual(validateStatusTransition('RECEIVED', { status: 'DISPATCHED', location: 'Dubai', correctionReason: 'Packed at the warehouse' }, 'Staff'), [])
})

test('manager correction requires a reason', () => {
  assert.equal(isCorrection('RECEIVED', 'ON_TRANSIT'), true)
  assert.ok(validateStatusTransition('RECEIVED', { status: 'ON_TRANSIT', location: 'Dubai' }, 'Manager').some(error => error.includes('Reason')))
  assert.deepEqual(validateStatusTransition('RECEIVED', { status: 'ON_TRANSIT', location: 'Dubai', correctionReason: 'Legacy record correction' }, 'Manager'), [])
})

test('customs type and delivery confirmation are mandatory', () => {
  assert.ok(validateStatusTransition('ON_TRANSIT', { status: 'IN_CUSTOMS', location: 'DAR' }, 'Operations Staff').some(error => error.includes('Customs type')))
  assert.ok(validateStatusTransition('ARRIVED', { status: 'DELIVERED', location: 'Moshi' }, 'Operations Staff').length >= 2)
  assert.deepEqual(validateStatusTransition('ARRIVED', { status: 'DELIVERED', location: 'Moshi', delivery: { recipientName: 'Asha', deliveredAt: '2026-08-15T10:00:00.000Z' } }, 'Operations Staff'), [])
})

test('timeline state marks earlier, current and future stages', () => {
  assert.equal(timelineState('IN_CUSTOMS', 'PACKED'), 'complete')
  assert.equal(timelineState('IN_CUSTOMS', 'IN_CUSTOMS'), 'current')
  assert.equal(timelineState('IN_CUSTOMS', 'DELIVERED'), 'future')
})

test('optional steps can be used or skipped without a correction', () => {
  assert.equal(isCorrection('RECEIVED', 'PROCESSING'), false)
  assert.equal(isCorrection('RECEIVED', 'READY_FOR_PACKING'), false)
  assert.equal(isCorrection('PROCESSING', 'PACKED'), false)
  assert.equal(isCorrection('ON_TRANSIT', 'IN_CUSTOMS'), false)
  assert.equal(isCorrection('IN_CUSTOMS', 'CUSTOMS_CLEARED'), false)
  assert.equal(isCorrection('IN_CUSTOMS', 'ARRIVED'), false)
  assert.equal(isCorrection('ARRIVED', 'OUT_FOR_DELIVERY'), false)
  assert.equal(isCorrection('ARRIVED', 'DELIVERED'), false)
  assert.equal(isCorrection('CREATED', 'RECEIVED'), false)
})

test('skipping a milestone or going back is a correction', () => {
  assert.equal(isCorrection('CREATED', 'PROCESSING'), true)
  assert.equal(isCorrection('ON_TRANSIT', 'ARRIVED'), true)
  assert.equal(isCorrection('ON_TRANSIT', 'CUSTOMS_CLEARED'), true)
  assert.equal(isCorrection('DELIVERED', 'ARRIVED'), true)
  assert.equal(isCorrection('PACKED', 'PACKED'), true)
})

test('status choices: staff get next steps only, managers also get corrections', () => {
  const staff = statusChoices('ON_TRANSIT', false)
  assert.deepEqual(staff.next, ['IN_CUSTOMS'])
  assert.deepEqual(staff.corrections, [])
  const manager = statusChoices('ARRIVED', true)
  assert.deepEqual(manager.next, ['READY_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED'])
  assert.ok(manager.corrections.includes('RECEIVED'))
  assert.equal(manager.corrections.includes('ARRIVED'), false)
})

test('optional steps map to their milestone and side', () => {
  assert.equal(milestoneFor('PROCESSING'), 'RECEIVED')
  assert.equal(milestoneFor('CUSTOMS_CLEARED'), 'IN_CUSTOMS')
  assert.equal(milestoneFor('CREATED'), 'RECEIVED')
  assert.equal(statusSide('READY_FOR_PACKING'), 'origin')
  assert.equal(statusSide('OUT_FOR_DELIVERY'), 'destination')
})
