import assert from 'node:assert/strict'
import test from 'node:test'
import { shipmentWhatsappMessage, statementWhatsappMessage, whatsappLink, whatsappNumber } from './whatsapp.ts'

test('turns local Tanzanian and international numbers into wa.me digits', () => {
  assert.equal(whatsappNumber('0712 345 678'), '255712345678')
  assert.equal(whatsappNumber('+255 712-345-678'), '255712345678')
  assert.equal(whatsappNumber('712345678'), '255712345678')
  assert.equal(whatsappNumber('+971 50 123 4567'), '971501234567')
  assert.equal(whatsappNumber('00971501234567'), '971501234567')
  assert.equal(whatsappNumber(''), null)
  assert.equal(whatsappNumber('123'), null)
})

test('builds a link with the message encoded', () => {
  assert.equal(whatsappLink('0712345678', 'Habari & karibu'), 'https://wa.me/255712345678?text=Habari%20%26%20karibu')
  assert.equal(whatsappLink(undefined, 'x'), null)
})

test('messages show the balance or that it is paid', () => {
  const owing = shipmentWhatsappMessage({ companyName: 'KML', customerName: 'Asha', trackingNumber: 'KML-SHP-1', statusLabel: 'Arrived', balance: 120000, currency: 'TZS', trackingUrl: 'https://x/?tracking=KML-SHP-1' })
  assert.match(owing, /Salio la kulipa: TZS 120,000\./)
  const paid = shipmentWhatsappMessage({ companyName: 'KML', customerName: 'Asha', trackingNumber: 'KML-SHP-1', statusLabel: 'Arrived', balance: 0, currency: 'USD', trackingUrl: 'u' })
  assert.match(paid, /Malipo yamekamilika/)
  const statement = statementWhatsappMessage({ companyName: 'KML', customerName: 'Asha', owed: { USD: 50, TZS: 0 }, unpaidShipments: ['A', 'B'] })
  assert.match(statement, /- USD 50\.00/)
  assert.doesNotMatch(statement, /TZS/)
})
