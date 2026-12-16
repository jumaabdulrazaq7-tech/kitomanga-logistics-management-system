import assert from 'node:assert/strict'
import test from 'node:test'
import { businessDate, getBusinessTimeZone, setBusinessTimeZone } from './businessDate.ts'

test('the business day follows the company time zone, not UTC', () => {
  const lateUtc = new Date('2026-12-16T21:30:00Z') // 01:30 on the 17th in Dubai, 00:30 in Dar es Salaam
  assert.equal(businessDate(lateUtc, 'Asia/Dubai'), '2026-12-17')
  assert.equal(businessDate(lateUtc, 'Africa/Dar_es_Salaam'), '2026-12-17')
  assert.equal(businessDate(lateUtc, 'UTC'), '2026-12-16')
})

test('an empty or invalid time zone falls back to Asia/Dubai', () => {
  setBusinessTimeZone('Not/AZone')
  assert.equal(getBusinessTimeZone(), 'Asia/Dubai')
  setBusinessTimeZone('')
  assert.equal(getBusinessTimeZone(), 'Asia/Dubai')
  setBusinessTimeZone(' Africa/Dar_es_Salaam ')
  assert.equal(getBusinessTimeZone(), 'Africa/Dar_es_Salaam')
  assert.equal(businessDate(new Date('2026-12-16T21:30:00Z')), '2026-12-17')
  setBusinessTimeZone(undefined)
})
