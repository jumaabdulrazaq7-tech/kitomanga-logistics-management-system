import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isShareToken, isValidEmail, shareEmailMessage, shareEmailSubject, shareFileName, shareLinkUrl, shareWhatsappMessage } from './documentShareText.ts'

const token = 'a'.repeat(64)
const base = { companyName: 'KITOMANGA LOGISTICS', customerName: 'Asha Juma', type: 'INVOICE' as const, number: 'KML-INV-20261216-0001', link: shareLinkUrl('https://app.example.test/', token), expiresAt: '2026-12-19T10:00:00Z', timeZone: 'UTC', trackingNumber: 'KML-SHP-20261216-0001' }

test('share links carry only the token, on the app page', () => {
  assert.equal(base.link, `https://app.example.test/?document=${token}`)
  assert.equal(isShareToken(token), true)
  assert.equal(isShareToken('abc'), false)
  assert.equal(isShareToken(`${token}x`), false)
})

test('email subject and message are filled in', () => {
  assert.equal(shareEmailSubject(base), 'Invoice KML-INV-20261216-0001 (Shipment KML-SHP-20261216-0001) — KITOMANGA LOGISTICS')
  const body = shareEmailMessage(base)
  assert.match(body, /^Dear Asha Juma,/)
  assert.match(body, /invoice KML-INV-20261216-0001 for shipment KML-SHP-20261216-0001/)
  assert.ok(body.includes(base.link))
  assert.match(body, /19 Dec 2026, 10:00/)
  assert.ok(body.trim().endsWith('KITOMANGA LOGISTICS'))
})

test('WhatsApp message includes the secure link', () => {
  const text = shareWhatsappMessage({ ...base, type: 'PAYMENT_RECEIPT', number: 'KML-RCP-1', customerName: '' })
  assert.match(text, /^Habari mteja wetu,/)
  assert.match(text, /Risiti ya malipo yako KML-RCP-1 ya mzigo KML-SHP-20261216-0001/)
  assert.ok(text.includes(base.link))
})

test('file names are safe', () => {
  assert.equal(shareFileName('INVOICE', 'KML-INV-1'), 'Invoice-KML-INV-1.pdf')
  assert.equal(shareFileName('GRN', '../a b/c'), 'Goods-Received-Note-a-b-c.pdf')
  assert.match(shareFileName('PACKING_LIST', 'x'.repeat(300)), /^[0-9A-Za-z._-]{1,120}\.pdf$/)
})

test('email addresses are checked', () => {
  assert.equal(isValidEmail('customer@example.com'), true)
  assert.equal(isValidEmail('customer@example'), false)
  assert.equal(isValidEmail('a b@example.com'), false)
})

test('several documents go in one WhatsApp message, one link each', async () => {
  const { bulkLinksBlock, bulkShareWhatsappMessage, bulkShareEmailMessage, bulkShareEmailSubject, fillLinks, LINKS_PLACEHOLDER, bundleFileName } = await import('./documentShareText.ts')
  const items = [
    { type: 'INVOICE' as const, number: 'KML-INV-1', link: 'https://app.example.test/?document=1' },
    { type: 'PAYMENT_RECEIPT' as const, number: 'KML-RCP-2', link: 'https://app.example.test/?document=2' },
  ]
  const template = bulkShareWhatsappMessage({ companyName: 'KITOMANGA LOGISTICS', customerName: 'Asha', count: 2, expiresAt: '2026-12-19T10:00:00Z', timeZone: 'UTC' })
  assert.ok(template.includes(LINKS_PLACEHOLDER))
  assert.match(template, /nyaraka 2 zako/)
  const text = fillLinks(template, bulkLinksBlock(items, 'sw'))
  assert.ok(!text.includes(LINKS_PLACEHOLDER))
  assert.match(text, /1\. Ankara \(Invoice\) KML-INV-1:\nhttps:\/\/app\.example\.test\/\?document=1/)
  assert.match(text, /2\. Risiti ya malipo KML-RCP-2:/)
  // Staff deleted the placeholder: links still go at the end.
  assert.ok(fillLinks('Habari', bulkLinksBlock(items, 'en')).endsWith('2. Payment Receipt KML-RCP-2:\nhttps://app.example.test/?document=2'))
  assert.equal(bulkShareEmailSubject({ companyName: 'KML', count: 1 }), 'Your 1 document — KML')
  assert.match(bulkShareEmailMessage({ companyName: 'KML', count: 3, expiresAt: '2026-12-19T10:00:00Z', timeZone: 'UTC' }), /your 3 documents below/)
  assert.equal(bundleFileName('KML-CUS-0001 Asha & Co', 4, '2026-12-17'), 'Documents-KML-CUS-0001-Asha-Co-4-2026-12-17.pdf')
})
