import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isCustomerSort, sortCustomers } from './customerSort.ts'

const rows = [
  { id: '1', name: 'zainabu Ali', company: '', createdAt: '2026-01-03T00:00:00Z' },
  { id: '2', name: 'Abdul Juma', company: '', createdAt: '2026-01-01T00:00:00Z' },
  { id: '3', name: 'baraka Mussa', company: '', createdAt: '2026-01-04T00:00:00Z' },
  { id: '4', name: 'Ámina Said', company: '', createdAt: '2026-01-02T00:00:00Z' },
]

test('customers sort A–Z by full name, ignoring case and accents', () => {
  assert.deepEqual(sortCustomers(rows, 'name-asc').map(r => r.id), ['2', '4', '3', '1'])
})

test('customers sort Z–A', () => {
  assert.deepEqual(sortCustomers(rows, 'name-desc').map(r => r.id), ['1', '3', '4', '2'])
})

test('customers sort by created date both ways', () => {
  assert.deepEqual(sortCustomers(rows, 'newest').map(r => r.id), ['3', '1', '4', '2'])
  assert.deepEqual(sortCustomers(rows, 'oldest').map(r => r.id), ['2', '4', '1', '3'])
})

test('sorting does not change the input list', () => {
  const copy = rows.map(r => r.id)
  sortCustomers(rows, 'name-asc')
  assert.deepEqual(rows.map(r => r.id), copy)
})

test('only known sort values are accepted', () => {
  assert.equal(isCustomerSort('name-asc'), true)
  assert.equal(isCustomerSort('price'), false)
})

test('customers added on the same day keep their customer number order', () => {
  const sameDay = [
    { id: 'b', name: 'B', company: '', createdAt: '2026-01-01', customerCode: 'KML-CUS-0010' },
    { id: 'a', name: 'A', company: '', createdAt: '2026-01-01', customerCode: 'KML-CUS-0002' },
  ]
  assert.deepEqual(sortCustomers(sameDay, 'newest').map(r => r.id), ['b', 'a'])
  assert.deepEqual(sortCustomers(sameDay, 'oldest').map(r => r.id), ['a', 'b'])
})
