import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatFileSize, noteWithReference, receiptFileError, receiptMimeType, receiptStoragePath } from './paymentReceipt.ts'

test('JPG, JPEG, PNG and PDF receipts are accepted', () => {
  assert.equal(receiptMimeType({ name: 'a.jpg', type: 'image/jpeg' }), 'image/jpeg')
  assert.equal(receiptMimeType({ name: 'a.JPEG', type: '' }), 'image/jpeg')
  assert.equal(receiptMimeType({ name: 'a.png', type: 'image/png' }), 'image/png')
  assert.equal(receiptMimeType({ name: 'slip.pdf', type: 'application/pdf' }), 'application/pdf')
  assert.equal(receiptMimeType({ name: 'slip.pdf', type: 'application/octet-stream' }), 'application/pdf')
})

test('other types, empty and large files are refused', () => {
  assert.match(receiptFileError({ name: 'a.gif', type: 'image/gif', size: 10 }) ?? '', /JPG, PNG or PDF/)
  assert.match(receiptFileError({ name: 'a.exe.jpg', type: 'application/x-msdownload', size: 10 }) ?? '', /JPG, PNG or PDF/)
  assert.match(receiptFileError({ name: 'a.jpg', type: 'image/jpeg', size: 0 }) ?? '', /empty/)
  assert.match(receiptFileError({ name: 'a.jpg', type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }) ?? '', /5 MB/)
  assert.equal(receiptFileError({ name: 'a.jpg', type: 'image/jpeg', size: 5 * 1024 * 1024 }), null)
})

test('storage path is <payment id>/<time>.<ext> and refuses unsafe ids', () => {
  assert.equal(receiptStoragePath('pay_123', 'image/jpeg', 1734300000000), 'pay_123/1734300000000.jpg')
  assert.equal(receiptStoragePath('pay_123', 'application/pdf', 1734300000000), 'pay_123/1734300000000.pdf')
  assert.throws(() => receiptStoragePath('../x', 'image/png'))
  assert.throws(() => receiptStoragePath('pay', 'image/gif'))
})

test('reference is added to the note', () => {
  assert.equal(noteWithReference('', ''), '')
  assert.equal(noteWithReference('Balance', ''), 'Balance')
  assert.equal(noteWithReference('', 'MP123'), 'Ref: MP123')
  assert.equal(noteWithReference(' Balance ', ' MP123 '), 'Balance · Ref: MP123')
})

test('file sizes read well', () => {
  assert.equal(formatFileSize(512), '512 B')
  assert.equal(formatFileSize(2048), '2 KB')
  assert.equal(formatFileSize(3 * 1024 * 1024), '3.0 MB')
})
