import test from 'node:test'
import assert from 'node:assert/strict'
import { translateToSwahili } from './index.ts'
import { SW_EXACT, SW_PATTERNS } from './sw.ts'

test('exact text is translated and keeps its surrounding spaces', () => {
  assert.equal(translateToSwahili('Shipments'), 'Mizigo')
  assert.equal(translateToSwahili('  Record Payment '), '  Rekodi Malipo ')
  assert.equal(translateToSwahili('Track\n   Your Shipment'), 'Fuatilia Mzigo Wako')
})

test('customer data and numbers are left as entered', () => {
  assert.equal(translateToSwahili('Carton of spare parts'), 'Carton of spare parts')
  assert.equal(translateToSwahili('KML-SHP-20261219-0001'), 'KML-SHP-20261219-0001')
  assert.equal(translateToSwahili('$ 420.00'), '$ 420.00')
})

test('patterns fill in values, translate them and handle plurals', () => {
  assert.equal(translateToSwahili('Shipment date changed to 2026-12-18.'), 'Tarehe ya mzigo imebadilishwa kuwa 2026-12-18.')
  assert.equal(translateToSwahili('Status: In Customs → Customs Cleared'), 'Hali: Uko Forodhani → Umetoka Forodhani')
  assert.equal(translateToSwahili('3 receipts recorded: KML-RCP-1'), 'Risiti 3 zimerekodiwa: KML-RCP-1')
  assert.equal(translateToSwahili('1 receipt recorded: KML-RCP-1'), 'Risiti 1 zimerekodiwa: KML-RCP-1')
  assert.equal(translateToSwahili('2 of 7 customers'), 'wateja 2 kati ya 7')
})

test('a count pattern does not swallow ordinary words', () => {
  // "{n} shipment{s}" needs a number in front.
  assert.equal(translateToSwahili('Sample shipments'), 'Sample shipments')
})

test('every pattern places all of its values', () => {
  for (const [source, target] of SW_PATTERNS) {
    const count = (source.match(/\{(n|s)?\}/g) ?? []).length
    const numbered = target.match(/\{\d\}/g)
    if (numbered) for (const ref of numbered) assert.ok(Number(ref[1]) <= count, `${source} -> ${target}`)
    else assert.equal((target.match(/\{\}/g) ?? []).length, count, `${source} -> ${target}`)
  }
})

test('the dictionary has no empty English keys', () => {
  for (const key of Object.keys(SW_EXACT)) assert.ok(key.trim().length > 0)
})
