import assert from 'node:assert/strict'
import test from 'node:test'
import { toCsv } from './csv.ts'

test('quotes commas, quotes and new lines', () => {
  assert.equal(toCsv(['A', 'B'], [['x, y', 'say "hi"'], ['line\nbreak', 3]]), 'A,B\r\n"x, y","say ""hi"""\r\n"line\nbreak",3')
})

test('keeps formulas from running in Excel but leaves numbers alone', () => {
  assert.equal(toCsv(['A'], [['=SUM(1)'], ['-12.5'], [-3], ['@cmd'], [null], [undefined]]), "A\r\n'=SUM(1)\r\n-12.5\r\n-3\r\n'@cmd\r\n\r\n")
})
