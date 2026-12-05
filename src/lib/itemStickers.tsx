import { renderToStaticMarkup } from 'react-dom/server'
import { QRCodeSVG } from 'qrcode.react'
import defaultLogo from '../imports/kitomanga-logo.png'
import type { CompanySettings, Customer, ItemStickerSize, Shipment, ShipmentItem } from '../types'
import { barcodePngDataUrl } from './barcode.ts'
import { companyLogoUrl } from './companyBranding'

export interface StickerEntry {
  item: ShipmentItem
  shipment: Shipment
  customer?: Customer
  copies?: number
}

export interface StickerDimensions { width: number; height: number; gap: number; qr: number; barcode: number; padX: number }

const SIZE_MM: Record<Exclude<ItemStickerSize, 'roll'>, { width: number; height: number; qr: number; barcode: number }> = {
  '50x30': { width: 50, height: 30, qr: 76, barcode: 4.5 },
  '60x40': { width: 60, height: 40, qr: 104, barcode: 5.5 },
  '100x50': { width: 100, height: 50, qr: 132, barcode: 8 },
}

// Receipt-style thermal printers on an 80mm roll print only about 72mm of
// it, so wide roll labels keep their content inside that band.
const PRINTABLE_WIDTH_MM = 72

export function stickerDimensions(size: ItemStickerSize, roll?: { width: number; height: number; gap: number }): StickerDimensions {
  if (size !== 'roll' || !roll) {
    const preset = SIZE_MM[size === 'roll' ? '60x40' : size]
    return { ...preset, gap: 0, padX: 1.5 }
  }
  const { width, height, gap } = roll
  return {
    width, height, gap,
    qr: Math.round(Math.min(width * 0.36, height - 14) * 3.2),
    barcode: Math.max(4.5, Math.min(9, height * 0.14)),
    padX: Math.max(1.5, (width - PRINTABLE_WIDTH_MM) / 2),
  }
}

export function itemQrUrl(itemCode: string, origin = window.location.origin): string {
  const url = new URL(origin)
  url.searchParams.set('item', itemCode)
  return url.toString()
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
  })[character] || character)
}

function stickerMarkup(entry: StickerEntry, dimensions: StickerDimensions, origin: string, logoUrl: string, brandName: string): string {
  const itemCode = entry.item.itemCode || `${entry.shipment.trackingNumber}-${String(entry.item.itemNumber).padStart(2, '0')}`
  const qr = renderToStaticMarkup(<QRCodeSVG value={itemQrUrl(itemCode, origin)} size={dimensions.qr} level="H" marginSize={1} />)
  const customerName = entry.customer?.company || entry.customer?.name || entry.shipment.customerNameSnapshot || 'Customer'
  // Code 128 barcode, no baked-in text (the item code is already printed
  // above it as `.item-code`) — coexists with the QR rather than
  // replacing it, same as every other generated document.
  const barcode = barcodePngDataUrl(itemCode, { displayValue: false, heightPx: 60 })
  return `<section class="sticker">
    <div class="brand"><img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(brandName)}" /></div>
    <div class="qr">${qr}</div>
    <div class="details">
      <div class="item-code">${escapeHtml(itemCode)}</div>
      <div class="label">CUSTOMER</div><div class="primary">${escapeHtml(customerName.toUpperCase())}</div>
      <div class="label">ITEM</div><div class="primary">${escapeHtml(entry.item.description.toUpperCase())}</div>
      <div class="qty"><span>QTY</span> ${escapeHtml(String(entry.item.quantity))} ${escapeHtml(entry.item.unit)}</div>
      <div class="footer"><span>${escapeHtml(entry.shipment.trackingNumber)}</span><strong>${escapeHtml(entry.shipment.shipmentType.toUpperCase())}</strong></div>
    </div>
    ${barcode ? `<div class="barcode"><img src="${escapeHtml(barcode)}" alt="" /></div>` : ''}
  </section>`
}

export function buildItemStickerHtml(
  entries: StickerEntry[],
  size: ItemStickerSize,
  origin = window.location.origin,
  logoUrl = new URL(defaultLogo, window.location.href).href,
  autoPrint = true,
  brandName = 'KITOMANGA LOGISTICS',
  roll?: { width: number; height: number; gap: number },
): string {
  const dimensions = stickerDimensions(size, roll)
  const small = dimensions.height <= 30
  // Item codes are ~24 monospace characters; shrink them to fit the column
  // beside the QR instead of clipping the last digits.
  const detailsWidthMm = dimensions.width - dimensions.padX * 2 - Math.round(dimensions.width * 0.36) - 1.5
  const itemCodePt = Math.min(small ? 7.5 : 9, Math.floor((detailsWidthMm / (24 * 0.6)) * 2.835 * 10) / 10)
  const printable = entries.flatMap(entry => Array.from(
    { length: Math.max(1, Math.min(100, Math.floor(entry.copies || 1))) },
    () => stickerMarkup(entry, dimensions, origin, logoUrl, brandName),
  ))
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(brandName)} Item Stickers</title>
    <style>
      @page { size: ${dimensions.width}mm ${dimensions.height + dimensions.gap}mm; margin: 0; }
      .page { width: ${dimensions.width}mm; height: ${dimensions.height + dimensions.gap}mm; overflow: hidden; page-break-after: always; break-after: page; }
      .page:last-child { page-break-after: auto; break-after: auto; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
      .sticker { width: ${dimensions.width}mm; height: ${dimensions.height}mm; padding: 1.5mm ${dimensions.padX}mm; display: grid; grid-template-columns: ${Math.round(dimensions.width * 0.36)}mm 1fr; grid-template-rows: 6mm 1fr ${dimensions.barcode}mm; gap: 0.8mm 1.5mm; overflow: hidden; border: 0.25mm solid #000; }
      .brand { grid-column: 1 / -1; height: 6mm; display: flex; align-items: center; border-bottom: 0.25mm solid #000; padding-bottom: 0.5mm; }
      .brand img { max-height: 5mm; max-width: 34mm; object-fit: contain; object-position: left center; filter: grayscale(1) contrast(1.4); }
      .qr { display: flex; align-items: center; justify-content: center; overflow: hidden; }
      .qr svg { width: 100%; height: auto; max-height: 100%; }
      .details { min-width: 0; display: flex; flex-direction: column; justify-content: center; line-height: 1.05; }
      .barcode { grid-column: 1 / -1; display: flex; align-items: center; justify-content: center; overflow: hidden; border-top: 0.2mm solid #000; }
      .barcode img { height: 100%; width: auto; max-width: 100%; object-fit: contain; }
      .item-code { font: 700 ${itemCodePt}pt ui-monospace, monospace; margin-bottom: 0.7mm; white-space: nowrap; }
      .label { font-size: ${small ? '4.5' : '5.5'}pt; font-weight: 700; margin-top: 0.35mm; }
      .primary { font-size: ${small ? '6.3' : '8'}pt; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .qty { font-size: ${small ? '7' : '9'}pt; font-weight: 900; margin-top: 0.7mm; }
      .qty span { font-size: 5pt; }
      .footer { display: flex; justify-content: space-between; gap: 1mm; margin-top: 0.8mm; padding-top: 0.5mm; border-top: 0.2mm solid #000; font-size: ${small ? '4.5' : '5.5'}pt; white-space: nowrap; }
      @media screen { body { background: #e5e7eb; padding: 10mm; } .page { height: auto; margin: 0 auto; } .sticker { margin: 0 auto 6mm; background: white; box-shadow: 0 2px 10px #999; } }
      @media print { .sticker { border-color: transparent; } }
    </style></head><body>${printable.map(sticker => `<div class="page">${sticker}</div>`).join('')}${autoPrint ? '<script>window.addEventListener(\'load\',()=>setTimeout(()=>window.print(),250));<\/script>' : ''}</body></html>`
}

export function printItemStickers(
  entries: StickerEntry[],
  settings: CompanySettings,
  size: ItemStickerSize = settings.defaultItemStickerSize,
): boolean {
  if (!entries.length) return false
  // Print from a hidden iframe instead of window.open(): pop-up windows are
  // blocked by browsers and are not allowed at all inside the Windows
  // desktop app (Tauri WebView2), which made "Print Sticker" fail there.
  const logoUrl = new URL(companyLogoUrl(settings.logoPath), window.location.href).href
  const roll = { width: settings.labelWidthMm, height: settings.labelHeightMm, gap: settings.labelGapMm }
  const html = buildItemStickerHtml(entries, size, window.location.origin, logoUrl, false, settings.companyName, roll)
  document.querySelectorAll('iframe[data-kml-sticker-print]').forEach(frame => frame.remove())
  const frame = document.createElement('iframe')
  frame.setAttribute('data-kml-sticker-print', '')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  let printed = false
  frame.onload = () => {
    const view = frame.contentWindow
    if (!view || printed) return
    printed = true
    const cleanup = () => setTimeout(() => frame.remove(), 500)
    view.addEventListener('afterprint', cleanup, { once: true })
    setTimeout(() => frame.remove(), 120_000)
    // Give the QR/barcode images a moment to paint before the dialog opens.
    setTimeout(() => {
      view.focus()
      view.print()
    }, 250)
  }
  frame.srcdoc = html
  document.body.appendChild(frame)
  return true
}
