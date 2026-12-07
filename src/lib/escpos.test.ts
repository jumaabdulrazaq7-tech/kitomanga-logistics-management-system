import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildFeedJob, buildLabelJob, toMonoBitmap } from './escpos.ts'

function rgba(width: number, height: number, black: (x: number, y: number) => boolean): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const value = black(x, y) ? 0 : 255
      pixels[i] = pixels[i + 1] = pixels[i + 2] = value
      pixels[i + 3] = 255
    }
  }
  return pixels
}

test('toMonoBitmap packs dark pixels MSB-first and pads rows to whole bytes', () => {
  const bitmap = toMonoBitmap(rgba(10, 2, (x, y) => (y === 0 && x === 0) || (y === 1 && x === 9)), 10, 2)
  assert.equal(bitmap.width, 16)
  assert.equal(bitmap.height, 2)
  assert.deepEqual([...bitmap.data], [0x80, 0x00, 0x00, 0x40])
})

test('toMonoBitmap treats transparent pixels as white paper', () => {
  const pixels = new Uint8ClampedArray(8 * 4) // all zero: black but fully transparent
  assert.deepEqual([...toMonoBitmap(pixels, 8, 1).data], [0])
})

test('buildLabelJob resets, prints raster bands and feeds the gap after every label', () => {
  const label = toMonoBitmap(rgba(16, 300, () => true), 16, 300)
  const job = [...buildLabelJob([label, label], 3)]
  assert.deepEqual(job.slice(0, 2), [0x1b, 0x40])
  // 300 rows -> bands of 128, 128 and 44 rows, each "GS v 0 0 2 0 rows 0".
  const header = (rows: number) => [0x1d, 0x76, 0x30, 0, 2, 0, rows, 0]
  let at = 5 // after ESC @ and ESC 3 0
  for (const _label of [1, 2]) {
    for (const rows of [128, 128, 44]) {
      assert.deepEqual(job.slice(at, at + 8), header(rows))
      at += 8 + rows * 2
    }
    assert.deepEqual(job.slice(at, at + 3), [0x1b, 0x4a, 24]) // 3mm = 24 dots
    at += 3
  }
  assert.deepEqual(job.slice(at), [0x1b, 0x32])
})

test('buildLabelJob splits feeds longer than 255 dots', () => {
  const label = toMonoBitmap(rgba(8, 1, () => false), 8, 1)
  const job = [...buildLabelJob([label], 40)] // 320 dots
  const feeds = job.flatMap((byte, i) => (byte === 0x1b && job[i + 1] === 0x4a ? [job[i + 2]] : []))
  assert.deepEqual(feeds, [255, 65])
})

test('buildLabelJob handles the largest allowed label (120 x 160mm) without overflowing', () => {
  const width = 576, height = 160 * 8
  const label = toMonoBitmap(new Uint8ClampedArray(width * height * 4), width, height)
  const job = buildLabelJob([label, label], 3)
  assert.ok(job.length > 2 * (width / 8) * height)
})

test('buildLabelJob can use the printer gap sensor instead of a measured gap', () => {
  const label = toMonoBitmap(rgba(8, 1, () => false), 8, 1)
  const job = [...buildLabelJob([label], 3, { gapSensor: true })]
  assert.deepEqual(job.slice(0, 5), [0x1b, 0x40, 0x1b, 0x33, 0])
  assert.deepEqual(job.slice(-4), [0x1d, 0x0c, 0x1b, 0x32])
  assert.ok(!job.some((byte, i) => byte === 0x1b && job[i + 1] === 0x4a && job[i + 2] === 24))
})

test('buildFeedJob only resets and feeds', () => {
  assert.deepEqual([...buildFeedJob(5)], [0x1b, 0x40, 0x1b, 0x4a, 40])
})
