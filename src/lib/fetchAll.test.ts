import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchAllRows } from './fetchAll.ts'

const table = Array.from({ length: 2345 }, (_, index) => ({ id: index }))
const fakeQuery = (calls: Array<[number, number]>, failAt?: number) => () => ({
  range: async (from: number, to: number) => {
    calls.push([from, to])
    if (from === failAt) return { data: null, error: { message: 'boom' } }
    return { data: table.slice(from, to + 1), error: null }
  },
})

test('reads every page until a short page comes back', async () => {
  const calls: Array<[number, number]> = []
  const result = await fetchAllRows(fakeQuery(calls))
  assert.equal(result.error, null)
  assert.equal(result.data?.length, 2345)
  assert.deepEqual(calls, [[0, 999], [1000, 1999], [2000, 2999]])
})

test('returns the error of any failed page', async () => {
  const result = await fetchAllRows(fakeQuery([], 1000))
  assert.equal(result.data, null)
  assert.equal(result.error?.message, 'boom')
})
