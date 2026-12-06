// Draws item stickers and shipping labels as pixel images at the printer's
// own resolution (8 dots per mm), ready to be sent with escpos.ts. Layouts
// are designed on a 576 x 400 dot grid (72 x 50mm, the printable band of an
// 80 x 50mm label) and scaled to the configured label roll.
import JsBarcode from 'jsbarcode'
import type { CompanySettings, Customer, Shipment } from '../types'
import { companyLogoUrl } from './companyBranding'
import { DOTS_PER_MM, MAX_PRINT_WIDTH_DOTS, toMonoBitmap, type MonoBitmap } from './escpos'
import { itemQrUrl, type StickerEntry } from './itemStickers'
import { qrPngDataUrl, trackingVerifyUrl } from './pdf'

export interface LabelRoll { width: number; height: number; gap: number }

const SANS = 'Arial, Helvetica, sans-serif'
const MONO = 'Consolas, "Courier New", monospace'

interface Surface {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  width: number
  height: number
  /** Scale from the 576 x 400 design grid. */
  s: number
}

function surface(roll: LabelRoll): Surface {
  const width = Math.floor(Math.min(MAX_PRINT_WIDTH_DOTS, roll.width * DOTS_PER_MM) / 8) * 8
  const height = Math.round(roll.height * DOTS_PER_MM)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This computer cannot draw labels (canvas unavailable).')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#000'
  ctx.strokeStyle = '#000'
  ctx.textBaseline = 'alphabetic'
  ctx.imageSmoothingEnabled = false
  return { canvas, ctx, width, height, s: Math.min(width / 576, height / 400) }
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = src
  })
}

/** Writes text, shrinking it (down to minSize) and then cutting it with "…" to fit maxWidth. */
function fitText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, size: number, weight: string, family = SANS, minSize = size * 0.7) {
  let current = size
  ctx.font = `${weight} ${current}px ${family}`
  while (current > minSize && ctx.measureText(text).width > maxWidth) {
    current -= 1
    ctx.font = `${weight} ${current}px ${family}`
  }
  let value = text
  if (ctx.measureText(value).width > maxWidth) {
    while (value.length > 1 && ctx.measureText(`${value}…`).width > maxWidth) value = value.slice(0, -1)
    value = `${value}…`
  }
  ctx.fillText(value, x, y)
}

function line(ctx: CanvasRenderingContext2D, x1: number, y: number, x2: number, thickness: number) {
  ctx.fillRect(x1, y, x2 - x1, Math.max(1, Math.round(thickness)))
}

function drawBarcode(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, width: number, height: number) {
  try {
    const barcode = document.createElement('canvas')
    JsBarcode(barcode, value, { format: 'CODE128', displayValue: false, height: Math.round(height), margin: 0, width: 2, background: '#ffffff', lineColor: '#000000' })
    // Keep bars whole dots: use the largest whole-number module width that fits.
    const modules = barcode.width / 2
    const moduleWidth = Math.max(1, Math.floor(width / modules))
    const drawWidth = modules * moduleWidth
    ctx.drawImage(barcode, x + Math.floor((width - drawWidth) / 2), y, drawWidth, height)
  } catch {
    // An unusual code that Code 128 rejects: the label still prints without a barcode.
  }
}

async function drawQr(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, size: number) {
  const dataUrl = await qrPngDataUrl(value, Math.round(size))
  const image = dataUrl ? await loadImage(dataUrl) : null
  if (image) ctx.drawImage(image, Math.round(x), Math.round(y), Math.round(size), Math.round(size))
}

function finish(target: Surface): MonoBitmap {
  const pixels = target.ctx.getImageData(0, 0, target.width, target.height)
  return toMonoBitmap(pixels.data, target.width, target.height)
}

export async function itemStickerBitmap(entry: StickerEntry, roll: LabelRoll, settings: CompanySettings, origin = window.location.origin): Promise<{ bitmap: MonoBitmap; canvas: HTMLCanvasElement }> {
  const target = surface(roll)
  const { ctx, width, height, s } = target
  const pad = Math.round(12 * s)
  const itemCode = entry.item.itemCode || `${entry.shipment.trackingNumber}-${String(entry.item.itemNumber).padStart(2, '0')}`
  const customerName = entry.customer?.company || entry.customer?.name || entry.shipment.customerNameSnapshot || 'Customer'

  // Logo row.
  const logo = await loadImage(new URL(companyLogoUrl(settings.logoPath), window.location.href).href)
  const logoHeight = Math.round(40 * s)
  if (logo) {
    const logoWidth = Math.min(Math.round(170 * s), (logo.width / logo.height) * logoHeight)
    ctx.drawImage(logo, pad, pad, logoWidth, logoHeight)
  } else {
    fitText(ctx, settings.companyName.toUpperCase(), pad, pad + 28 * s, width - 2 * pad, 26 * s, '700')
  }
  const ruleY = pad + logoHeight + Math.round(6 * s)
  line(ctx, pad, ruleY, width - pad, 3 * s)

  // Barcode along the bottom.
  const barcodeHeight = Math.round(62 * s)
  const barcodeY = height - pad - barcodeHeight
  line(ctx, pad, barcodeY - Math.round(10 * s), width - pad, 3 * s)
  // Use the full printable width: the label's own white edge beyond the
  // printable band is the quiet zone, and 2-dot bars scan far better than 1-dot.
  drawBarcode(ctx, itemCode, 0, barcodeY, width, barcodeHeight)

  // QR on the left, details on the right.
  const top = ruleY + Math.round(12 * s)
  const qrSize = Math.min(Math.round(0.38 * width), barcodeY - Math.round(22 * s) - top)
  await drawQr(ctx, itemQrUrl(itemCode, origin), pad, top, qrSize)
  const x = pad + qrSize + Math.round(14 * s)
  const w = width - pad - x
  let y = top + Math.round(26 * s)
  fitText(ctx, itemCode, x, y, w, 26 * s, '700', MONO, 14 * s)
  y += Math.round(26 * s)
  fitText(ctx, 'CUSTOMER', x, y, w, 15 * s, '700')
  y += Math.round(26 * s)
  fitText(ctx, customerName.toUpperCase(), x, y, w, 25 * s, '800')
  y += Math.round(24 * s)
  fitText(ctx, 'ITEM', x, y, w, 15 * s, '700')
  y += Math.round(26 * s)
  fitText(ctx, entry.item.description.toUpperCase(), x, y, w, 25 * s, '800')
  y += Math.round(34 * s)
  fitText(ctx, `QTY  ${entry.item.quantity} ${entry.item.unit}`.toUpperCase(), x, y, w, 28 * s, '900')
  const footerY = top + qrSize
  line(ctx, x, footerY - Math.round(24 * s), width - pad, 2 * s)
  const type = entry.shipment.shipmentType.toUpperCase()
  ctx.font = `700 ${Math.round(15 * s)}px ${SANS}`
  const typeWidth = ctx.measureText(type).width
  ctx.fillText(type, width - pad - typeWidth, footerY - Math.round(4 * s))
  fitText(ctx, entry.shipment.trackingNumber, x, footerY - Math.round(4 * s), w - typeWidth - 8 * s, 15 * s, '400')

  return { bitmap: finish(target), canvas: target.canvas }
}

export async function shippingLabelBitmap(shipment: Shipment, customer: Customer | undefined, roll: LabelRoll, settings: CompanySettings): Promise<{ bitmap: MonoBitmap; canvas: HTMLCanvasElement }> {
  const target = surface(roll)
  const { ctx, width, s } = target
  const pad = Math.round(14 * s)
  const S = (value: number) => Math.round(value * s)

  // Black header band.
  ctx.fillRect(0, 0, width, S(64))
  ctx.fillStyle = '#fff'
  fitText(ctx, settings.companyName.toUpperCase(), pad, S(32), width - 2 * pad, 28 * s, '700')
  fitText(ctx, 'SHIPPING LABEL', pad, S(54), width - 2 * pad, 15 * s, '400')
  ctx.fillStyle = '#000'

  const qrSize = S(150)
  const qrX = width - pad - qrSize
  await drawQr(ctx, trackingVerifyUrl(shipment.trackingNumber), qrX, S(74), qrSize)
  const leftWidth = qrX - pad - S(10)

  fitText(ctx, shipment.trackingNumber, pad, S(106), leftWidth, 30 * s, '700', SANS, 18 * s)
  const type = shipment.shipmentType.toUpperCase()
  ctx.font = `700 ${S(17)}px ${SANS}`
  const pillWidth = Math.min(leftWidth, ctx.measureText(type).width + S(28))
  ctx.beginPath()
  ctx.roundRect(pad, S(118), pillWidth, S(32), S(6))
  ctx.fill()
  ctx.fillStyle = '#fff'
  fitText(ctx, type, pad + S(14), S(140), pillWidth - S(20), 17 * s, '700')
  ctx.fillStyle = '#000'

  const valueX = pad + S(72)
  fitText(ctx, 'FROM:', pad, S(186), S(70), 17 * s, '700')
  fitText(ctx, shipment.origin, valueX, S(186), qrX - valueX - S(8), 21 * s, '400')
  fitText(ctx, 'TO:', pad, S(220), S(70), 17 * s, '700')
  fitText(ctx, `${shipment.destinationCity}, ${shipment.destination || settings.defaultDestinationCountry}`, valueX, S(220), qrX - valueX - S(8), 21 * s, '400')

  line(ctx, pad, S(240), width - pad, 2 * s)
  const column = (width - 2 * pad) / 3
  fitText(ctx, `${shipment.weightKg} kg`, pad, S(272), column - S(8), 23 * s, '700')
  fitText(ctx, `${shipment.volumeCbm} cbm`, pad + column, S(272), column - S(8), 23 * s, '700')
  fitText(ctx, `${shipment.pcs} pcs`, pad + column * 2, S(272), column - S(8), 23 * s, '700')
  line(ctx, pad, S(288), width - pad, 2 * s)

  fitText(ctx, 'CONSIGNEE', pad, S(314), width - 2 * pad, 15 * s, '700')
  fitText(ctx, customer?.company || customer?.name || shipment.customerNameSnapshot || 'N/A', pad, S(348), width - 2 * pad, 26 * s, '700')
  const contact = customer ? [customer.name, customer.phone].filter(Boolean).join(' | ') : ''
  if (contact) fitText(ctx, contact, pad, S(380), width - 2 * pad, 19 * s, '400')

  return { bitmap: finish(target), canvas: target.canvas }
}
