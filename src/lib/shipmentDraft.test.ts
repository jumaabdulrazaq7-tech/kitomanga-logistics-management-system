import assert from 'node:assert/strict'
import test from 'node:test'
import {
  draftCustomerLabel,
  draftStepLabel,
  emptyDraftForm,
  hasDraftContent,
  mergeDrafts,
  parseDraftForm,
  pendingDraftsKey,
  readPendingDrafts,
  writePendingDrafts,
  type ShipmentDraft,
} from './shipmentDraft.ts'

test('an untouched form is not a draft; any entry makes it one', () => {
  const form = emptyDraftForm('req-1')
  assert.equal(hasDraftContent(form), false)
  assert.equal(hasDraftContent({ ...form, customerSearch: 'Juma' }), true)
  assert.equal(hasDraftContent({ ...form, items: [{ ...form.items[0], description: 'TV' }] }), true)
  assert.equal(hasDraftContent({ ...form, shippingMethod: 'Sea Cargo' }), true)
  assert.equal(hasDraftContent({ ...form, step: 1 }), true)
})

test('a stored draft restores every field and keeps its request id', () => {
  const form = {
    ...emptyDraftForm('req-keep'),
    step: 4,
    customerId: 'cus-1',
    customerSearch: 'Demo',
    shippingMethod: 'Sea Cargo' as const,
    destinationCity: 'Arusha',
    items: [{ itemNumber: 1, description: 'Box', quantity: 3, unit: 'BOX' as const, sortOrder: 0 }],
    totalCbm: '2.5',
    invoiceCurrency: 'TZS' as const,
    notes: 'fragile',
  }
  assert.deepEqual(parseDraftForm(JSON.parse(JSON.stringify(form)), 'other'), form)
})

test('damaged or partial drafts open with safe defaults and never on the Create step', () => {
  const parsed = parseDraftForm({ step: 99, shippingMethod: 'Rocket', invoiceCurrency: 'EUR', items: [{ unit: 'TON', quantity: 'x' }] }, 'fallback')
  assert.equal(parsed.requestId, 'fallback')
  assert.equal(parsed.step, 6)
  assert.equal(parsed.shippingMethod, 'Air Cargo')
  assert.equal(parsed.invoiceCurrency, 'USD')
  assert.deepEqual(parsed.items, [{ itemNumber: 1, description: '', quantity: 1, unit: 'PCS', sortOrder: 0 }])
  assert.deepEqual(parseDraftForm(null, 'r').items.length, 1)
})

test('labels describe the customer and the step reached', () => {
  const form = { ...emptyDraftForm('r'), newCustomer: { name: ' New Co ', phone: '', email: '' } }
  assert.equal(draftCustomerLabel(form), 'New Co')
  assert.equal(draftCustomerLabel(form, 'Existing Ltd'), 'Existing Ltd')
  assert.equal(draftStepLabel(2), 'Step 3 of 8 · Cargo Items')
})

test('local safety copies round-trip and the newest version wins', () => {
  const memory = new Map<string, string>()
  const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v) }, removeItem: (k: string) => { memory.delete(k) } }
  const key = pendingDraftsKey('kml', 'user-1')
  const draft = (id: string, updatedAt: string): ShipmentDraft => ({ id, step: 0, customerLabel: id, shippingMethod: 'Air Cargo', form: emptyDraftForm(id), createdAt: updatedAt, updatedAt })
  writePendingDrafts(storage, key, { a: draft('a', '2026-12-02T10:00:00Z') })
  assert.equal(readPendingDrafts(storage, key).a.id, 'a')
  writePendingDrafts(storage, key, {})
  assert.equal(memory.has(key), false)
  memory.set(key, 'not json')
  assert.deepEqual(readPendingDrafts(storage, key), {})

  const merged = mergeDrafts(
    [draft('a', '2026-12-02T10:00:00Z'), draft('b', '2026-12-02T12:00:00Z')],
    { a: draft('a', '2026-12-02T13:00:00Z'), c: draft('c', '2026-12-02T11:00:00Z') },
  )
  assert.deepEqual(merged.map(d => [d.id, d.updatedAt]), [
    ['a', '2026-12-02T13:00:00Z'], ['b', '2026-12-02T12:00:00Z'], ['c', '2026-12-02T11:00:00Z'],
  ])
})
