import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeDocumentPrefix, previewDatedNumber, previewRunningNumber } from './autoNumber.ts'

test('dated document numbers follow PREFIX-YYYYMMDD-0001', () => {
  assert.equal(previewDatedNumber('KML-SHP', new Date(2026, 11, 1)), 'KML-SHP-20261201-0001')
  assert.equal(previewDatedNumber('KML-INV', new Date(2026, 0, 9), 42), 'KML-INV-20260109-0042')
})

test('customer numbers are undated running numbers', () => {
  assert.equal(previewRunningNumber('KML-CUS'), 'KML-CUS-0001')
  assert.equal(previewRunningNumber('KML-CUS', 12345), 'KML-CUS-12345')
})

test('prefixes are normalised the same way as on the server', () => {
  assert.equal(normalizeDocumentPrefix(' kml-rcp '), 'KML-RCP')
  assert.equal(normalizeDocumentPrefix('kml--pl/'), 'KML-PL')
})
