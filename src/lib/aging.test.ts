import assert from 'node:assert/strict'
import test from 'node:test'
import { agingBucket, agingByCurrency } from './aging.ts'

test('groups unpaid balances by age and currency', () => {
  assert.equal(agingBucket(0), '0-30')
  assert.equal(agingBucket(30), '0-30')
  assert.equal(agingBucket(31), '31-60')
  assert.equal(agingBucket(90), '61-90')
  assert.equal(agingBucket(91), '90+')
  const table = agingByCurrency([
    { balance: 100, currency: 'USD', since: '2026-12-10' },
    { balance: 50.5, currency: 'USD', since: '2026-10-01' },
    { balance: 0, currency: 'USD', since: '2026-01-01' },
    { balance: 300000, currency: 'TZS', since: '2026-08-01T10:00:00Z' },
  ], '2026-12-16')
  assert.deepEqual(table.USD, { '0-30': 100, '31-60': 0, '61-90': 50.5, '90+': 0 })
  assert.deepEqual(table.TZS, { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 300000 })
  assert.equal(table.AED, undefined)
})
