import { itemLineInCurrency } from './pricing'
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QRCodeSVG } from 'qrcode.react'
import type { Shipment, PaymentRecord, PackingList, PackingBox, PackingAllocation, CompanySettings, Customer, CargoExtraCharge, CombinedInvoice, Currency } from '../types'
import { formatAmount, CARGO_EXTRA_CHARGE_LABELS, shipmentStatusLabel } from '../types'
import defaultLogoUrl from '../imports/kitomanga-logo.png'
import { allocationContexts, formatPackingQuantity } from './packing'
import { companyLogoUrl } from './companyBranding'
import { shipmentFinancialSummary } from './accounting'
import { AGING_BUCKETS, agingByCurrency, type AgingBucket } from './aging'
import { daysBetween } from './dashboardStats'
import { reportFileName, type ReportSection } from './reportSection'
import { currencyLedgers, formatBalance, ledgerSections, openInvoices, type LedgerEntry } from './customerLedger'

// ─── helpers ──────────────────────────────────────────────────────────────────

async function loadLogoBase64(logoUrl = defaultLogoUrl): Promise<string | null> {
  try {
    const res = await fetch(logoUrl)
    const blob = await res.blob()
    return await new Promise<string>(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

// Small non-sensitive verification QR: links to the same public tracking page as the
// existing "QR Code — Tracking" share modal on ShipmentDetail (window.location.origin +
// ?tracking=<trackingNumber>) — no customer/financial data is encoded, only the tracking
// number that is already printed as plain text on every one of these documents. Takes an
// explicit `origin` (mirrors itemStickers.tsx's itemQrUrl) so it's usable outside a browser.
// `extraParams` lets a specific document (a receipt, an invoice) identify itself in the
// URL too — PublicTracking.tsx reads these to show e.g. "Verifying Receipt #RCT-..." —
// without needing a dedicated per-document-type verification backend/route.
export function trackingVerifyUrl(
  trackingNumber: string,
  origin: string = window.location.origin,
  extraParams?: Record<string, string | undefined>
): string {
  const params = new URLSearchParams({ tracking: trackingNumber })
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) {
      if (value) params.set(key, value)
    }
  }
  return `${origin}?${params.toString()}`
}

// Renders a QRCodeSVG to a PNG data URL so it can be embedded via jsPDF's addImage
// (jsPDF has no native SVG support). Mirrors loadLogoBase64's async-fetch-then-embed
// pattern already used for the company logo. Returns null on any failure (headless/
// test environments, canvas unavailable, etc.) so callers can fall back gracefully.
export async function qrPngDataUrl(value: string, pixelSize = 200): Promise<string | null> {
  try {
    const rawSvgMarkup = renderToStaticMarkup(createElement(QRCodeSVG, { value, size: pixelSize, level: 'M', marginSize: 1 }))
    // renderToStaticMarkup omits the xmlns attribute (fine for inline JSX in an HTML
    // document, but required for a standalone <img src="data:image/svg+xml...">
    // resource — without it Chromium/Firefox silently fail to decode the image).
    const svgMarkup = rawSvgMarkup.includes('xmlns=')
      ? rawSvgMarkup
      : rawSvgMarkup.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
    const svgDataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svgMarkup)))}`
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('QR image failed to load'))
      img.src = svgDataUrl
    })
    const canvas = document.createElement('canvas')
    canvas.width = pixelSize
    canvas.height = pixelSize
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(image, 0, 0, pixelSize, pixelSize)
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

function formatLongDate(iso: string): string {
  const d = new Date(iso.replace(/\s/, 'T'))
  return d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
}

// `logo` is pre-loaded once (async) by each caller via loadLogoBase64 and
// passed in here, rather than fetched inside this function — buildPackingListPDF
// calls this synchronously from inside forEach loops (once per page break),
// and threading async/await through those loops isn't worth the risk on a
// document this central. Pass null to fall back to text-only, as before.
type Rgb = [number, number, number]

function hexToRgb(value: string | undefined, fallback: Rgb): Rgb {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value?.trim() ?? '')
  return match ? [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)] : fallback
}

// Document colours come from Company Settings (defaults: KITOMANGA logo blue,
// logo red and website navy), never from hardcoded values in each document.
export function documentColors(settings: Pick<CompanySettings, 'primaryColor' | 'secondaryColor' | 'accentColor'>) {
  return {
    primary: hexToRgb(settings.primaryColor, [2, 58, 153]),
    secondary: hexToRgb(settings.secondaryColor, [217, 7, 20]),
    navy: hexToRgb(settings.accentColor, [2, 43, 111]),
  }
}

/** Verified contact details only: blank settings are simply omitted. */
export function companyContactLines(settings: CompanySettings): string[] {
  const registration = [settings.taxId && `TIN: ${settings.taxId}`, settings.registrationNumber && `Reg. No: ${settings.registrationNumber}`].filter(Boolean).join(' | ')
  return [
    settings.address,
    [settings.phone, settings.whatsapp && `WhatsApp: ${settings.whatsapp}`, settings.email].filter(Boolean).join(' | '),
    [settings.website?.replace(/^https?:\/\//, ''), registration].filter(Boolean).join(' | '),
  ].filter(Boolean)
}

/**
 * PDFs made for viewing, by their blob: URL. Sharing, joining and downloading
 * read the bytes from here instead of fetch(blobUrl): the installed Windows
 * app's web view refuses fetch() on blob: URLs ("Failed to fetch").
 */
const viewedPdfs = new Map<string, Blob>()

function blobUrl(doc: jsPDF): string {
  const blob = doc.output('blob')
  const url = URL.createObjectURL(blob)
  viewedPdfs.set(url, blob)
  return url
}

/** The PDF behind a blob: URL made by this module, if it is still known. */
export function pdfForUrl(url: string): Blob | undefined {
  return viewedPdfs.get(url)
}

/** Frees a blob: URL made by this module. */
export function releasePdfUrl(url: string): void {
  viewedPdfs.delete(url)
  URL.revokeObjectURL(url)
}

// ─── Document layout kit ──────────────────────────────────────────────────────
//
// Every A4 document shares one layout (modelled on the Horse Cargo documents
// the owner asked us to match): logo and company details on the left, the
// document title and number on the right, a brand-coloured rule, the parties
// and shipment facts beside a "Scan to verify document" QR box, brand-coloured
// section headings, light-grey table headers with thin row rules, bold total
// rows, a boxed Payment Information panel, signature lines and a
// "Company / Page x of y" footer on every page. Colours come from Company
// Settings through documentColors(), never from hardcoded brand values.

const MARGIN = 14
/** Space kept free for the footer (A4 portrait content ends at 280 mm). */
const FOOTER_SPACE = 17
const INK: Rgb = [17, 17, 17]
const MUTED: Rgb = [85, 85, 85]
const RULE: Rgb = [229, 232, 238]
const HEAD_FILL: Rgb = [241, 244, 248]
const GOOD: Rgb = [29, 138, 85]
const BAD: Rgb = [179, 38, 30]
const WARN: Rgb = [138, 90, 0]

type Cell = string | { content: string; colSpan?: number; styles?: Record<string, unknown> }

function lastY(doc: jsPDF): number {
  return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
}

/** Width of text drawn with extra letter spacing (jsPDF's own alignment ignores charSpace). */
function spacedWidth(doc: jsPDF, text: string, charSpace: number): number {
  return doc.getTextWidth(text) + charSpace * Math.max(0, text.length - 1)
}

function ensureSpace(doc: jsPDF, y: number, needed: number): number {
  if (y + needed <= doc.internal.pageSize.getHeight() - FOOTER_SPACE) return y
  doc.addPage()
  return 16
}

/** Header: logo + company details (left), title + number + extra lines (right), brand rule. */
function documentHeader(doc: jsPDF, settings: CompanySettings, logo: string | null, title: string, ref: string, extra: string[] = []): number {
  const pageW = doc.internal.pageSize.getWidth()
  const colors = documentColors(settings)
  const top = 12
  let textX = MARGIN
  let logoBottom = top
  if (logo) {
    let width = 20
    let height = 20
    try {
      const props = doc.getImageProperties(logo)
      height = Math.min(22, width * props.height / props.width)
      width = height * props.width / props.height
    } catch { /* keep the square default */ }
    doc.addImage(logo, 'PNG', MARGIN, top, width, height)
    textX = MARGIN + width + 4
    logoBottom = top + height
  }
  const leftWidth = pageW - MARGIN - textX - 64
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(13)
  doc.setTextColor(...colors.primary)
  doc.text(doc.splitTextToSize(settings.companyName, leftWidth)[0] ?? '', textX, top + 5)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.8)
  doc.setTextColor(...MUTED)
  let leftY = top + 10
  for (const line of [settings.businessType, ...companyContactLines(settings)].filter(Boolean)) {
    for (const part of doc.splitTextToSize(line, leftWidth).slice(0, 2)) {
      doc.text(part, textX, leftY)
      leftY += 3.7
    }
  }

  const right = pageW - MARGIN
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.setTextColor(...colors.primary)
  doc.text(title, right - spacedWidth(doc, title, 0.6), top + 6, { charSpace: 0.6 })
  doc.setFont('courier', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...INK)
  doc.text(ref, right, top + 12, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  let rightY = top + 17
  for (const line of extra.filter(Boolean)) {
    doc.text(line, right, rightY, { align: 'right' })
    rightY += 4.2
  }

  const ruleY = Math.max(logoBottom, leftY - 1.5, rightY - 2) + 3
  doc.setDrawColor(...colors.primary)
  doc.setLineWidth(1)
  doc.line(MARGIN, ruleY, right, ruleY)
  doc.setLineWidth(0.2)
  doc.setTextColor(...INK)
  return ruleY + 7
}

/** The bordered QR box beside the parties: "Scan to verify document" plus the document's status. */
async function verifyBox(doc: jsPDF, value: string, y: number, status: string, statusColor: Rgb = GOOD): Promise<{ x: number; bottom: number }> {
  const pageW = doc.internal.pageSize.getWidth()
  const width = 40
  const x = pageW - MARGIN - width
  const qr = await qrPngDataUrl(value, 240)
  const height = 47
  doc.setDrawColor(...RULE)
  doc.setLineWidth(0.3)
  doc.roundedRect(x, y, width, height, 2, 2)
  if (qr) doc.addImage(qr, 'PNG', x + 5, y + 3, 30, 30)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7)
  doc.setTextColor(68, 68, 68)
  doc.text('Scan to verify document', x + width / 2, y + 38, { align: 'center' })
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...statusColor)
  doc.text(status, x + width / 2, y + 42.5, { align: 'center' })
  doc.setTextColor(...INK)
  return { x, bottom: y + height }
}

/** Side-by-side party columns: small grey uppercase heading, bold first line, then details. */
function partyColumns(doc: jsPDF, x: number, y: number, width: number, columns: Array<{ heading: string; lines: string[] }>): number {
  const columnWidth = width / columns.length
  let end = y
  columns.forEach((column, index) => {
    const cx = x + index * columnWidth
    let cy = y
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    doc.setTextColor(119, 119, 119)
    doc.text(column.heading.toUpperCase(), cx, cy, { charSpace: 0.3 })
    cy += 5
    column.lines.filter(Boolean).forEach((line, n) => {
      doc.setFont('helvetica', n === 0 ? 'bold' : 'normal')
      doc.setFontSize(n === 0 ? 9.5 : 8.8)
      doc.setTextColor(...INK)
      for (const part of doc.splitTextToSize(line, columnWidth - 4)) {
        doc.text(part, cx, cy)
        cy += 4.3
      }
    })
    end = Math.max(end, cy)
  })
  return end + 2
}

/** A row of labelled facts (Shipment | Mode | Route | Status) with a rule beneath. */
function factRow(doc: jsPDF, x: number, y: number, width: number, cells: Array<[string, string]>): number {
  const cellWidth = width / cells.length
  let end = y
  cells.forEach(([label, value], index) => {
    const cx = x + index * cellWidth + 2
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.8)
    doc.setTextColor(...INK)
    doc.text(label, cx, y + 4)
    doc.setFont('helvetica', 'normal')
    let cy = y + 8.5
    for (const part of doc.splitTextToSize(value || '—', cellWidth - 4)) {
      doc.text(part, cx, cy)
      cy += 4.2
    }
    end = Math.max(end, cy)
  })
  doc.setDrawColor(...RULE)
  doc.line(x, end, x + width, end)
  return end + 3
}

/** Key/value rows (label left, value right), as on the receipt. */
function keyValueTable(doc: jsPDF, y: number, width: number, rows: Array<[string, string, ('total' | 'alert')?]>): number {
  autoTable(doc, {
    startY: y,
    body: rows.map(([label, value]) => [label, value]),
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: { top: 2.3, bottom: 2.3, left: 2, right: 2 }, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.2 } },
    columnStyles: { 0: { cellWidth: 48, textColor: MUTED }, 1: { fontStyle: 'normal' } },
    tableWidth: width,
    margin: { left: MARGIN, right: doc.internal.pageSize.getWidth() - MARGIN - width },
    didParseCell: data => {
      const kind = rows[data.row.index]?.[2]
      if (kind === 'total') {
        data.cell.styles.fontStyle = 'bold'
        data.cell.styles.textColor = INK
        data.cell.styles.lineWidth = { top: 0.5, bottom: 0.2 }
        data.cell.styles.lineColor = [51, 51, 51]
        if (data.column.index === 1) data.cell.styles.fontSize = 13
      }
      if (kind === 'alert' && data.column.index === 1) {
        data.cell.styles.fontStyle = 'bold'
        data.cell.styles.textColor = BAD
      }
    },
  })
  return lastY(doc) + 4
}

function sectionTitle(doc: jsPDF, settings: CompanySettings, y: number, title: string): number {
  y = ensureSpace(doc, y, 22)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10.5)
  doc.setTextColor(...documentColors(settings).primary)
  doc.text(title.toUpperCase(), MARGIN, y + 2)
  doc.setTextColor(...INK)
  return y + 5
}

function note(doc: jsPDF, y: number, text: string, size = 7.8): number {
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(size)
  doc.setTextColor(...MUTED)
  const width = doc.internal.pageSize.getWidth() - MARGIN * 2
  for (const line of doc.splitTextToSize(text, width)) {
    y = ensureSpace(doc, y, 4)
    doc.text(line, MARGIN, y)
    y += size * 0.45
  }
  doc.setTextColor(...INK)
  return y + 1.5
}

/** Table in the shared style. Rows whose index is in `totalRows` are bold with a dark rule above. */
function documentTable(doc: jsPDF, y: number, head: string[], body: Cell[][], options: {
  totalRows?: number[]
  rightAligned?: number[]
  widths?: Record<number, number>
  fontSize?: number
} = {}): number {
  const columnStyles: Record<number, Record<string, unknown>> = {}
  options.rightAligned?.forEach(index => { columnStyles[index] = { ...columnStyles[index], halign: 'right' } })
  Object.entries(options.widths ?? {}).forEach(([index, width]) => { columnStyles[Number(index)] = { ...columnStyles[Number(index)], cellWidth: width } })
  autoTable(doc, {
    startY: y,
    head: [head],
    body,
    theme: 'plain',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    styles: { font: 'helvetica', fontSize: options.fontSize ?? 8.8, cellPadding: { top: 2.4, bottom: 2.4, left: 2.2, right: 2.2 }, textColor: INK, lineColor: RULE, lineWidth: { bottom: 0.2 }, overflow: 'linebreak' },
    headStyles: { fillColor: HEAD_FILL, fontStyle: 'bold', fontSize: (options.fontSize ?? 8.8) - 0.8, textColor: [20, 20, 20], lineColor: [204, 204, 221], lineWidth: { bottom: 0.3 } },
    columnStyles,
    margin: { left: MARGIN, right: MARGIN, top: 16, bottom: 18 },
    didParseCell: data => {
      if (data.section === 'head' && options.rightAligned?.includes(data.column.index)) data.cell.styles.halign = 'right'
      if (data.section === 'body' && options.totalRows?.includes(data.row.index)) {
        data.cell.styles.fontStyle = 'bold'
        data.cell.styles.lineWidth = { top: 0.5, bottom: 0.2 }
        data.cell.styles.lineColor = [51, 51, 51]
      }
    },
  })
  return lastY(doc) + 5
}

/** A bordered stamp such as PAID / PARTIAL / UNPAID / VOID. */
function stamp(doc: jsPDF, text: string, color: Rgb, x: number, y: number) {
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  const width = spacedWidth(doc, text, 0.6) + 9
  doc.setDrawColor(...color)
  doc.setLineWidth(0.7)
  doc.roundedRect(x - width, y - 7, width, 10, 1.5, 1.5)
  doc.setTextColor(...color)
  doc.text(text, x - width / 2 - spacedWidth(doc, text, 0.6) / 2, y, { charSpace: 0.6 })
  doc.setLineWidth(0.2)
  doc.setTextColor(...INK)
}

/** Boxed "Payment Information" panel built only from what an administrator has configured. */
function paymentInformation(doc: jsPDF, settings: CompanySettings, y: number): number {
  const columns: Array<{ heading: string; rows: Array<[string, string]> }> = []
  const bankRows: Array<[string, string]> = ([
    ['Account Name:', settings.bankAccountName],
    ['Account Number:', settings.bankAccount],
    ['Bank:', settings.bankName],
    ['SWIFT:', settings.bankSwift],
    ['IBAN:', settings.iban],
  ] as Array<[string, string]>).filter(([, value]) => Boolean(value?.trim()))
  if (bankRows.length) columns.push({ heading: settings.bankName || 'Bank', rows: bankRows })
  if (settings.paymentInstructions?.trim()) columns.push({ heading: 'How to pay', rows: [['', settings.paymentInstructions.trim()]] })
  if (!columns.length) return y

  const pageW = doc.internal.pageSize.getWidth()
  const colors = documentColors(settings)
  const width = pageW - MARGIN * 2
  const columnWidth = (width - 10) / Math.max(columns.length, 2)
  const measure = (column: typeof columns[number]) => column.rows.reduce((height, [label, value]) =>
    height + (label ? 4 : 0) + doc.splitTextToSize(value, columnWidth - 4).length * 3.8 + 1.5, 6)
  doc.setFontSize(8.3)
  const innerHeight = Math.max(...columns.map(measure))
  const boxHeight = innerHeight + 9
  y = ensureSpace(doc, y, boxHeight + 4)
  doc.setDrawColor(...colors.primary)
  doc.setLineWidth(0.25)
  doc.roundedRect(MARGIN, y, width, boxHeight, 1.5, 1.5)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10.5)
  doc.setTextColor(...colors.primary)
  doc.text('PAYMENT INFORMATION', MARGIN + 5, y + 7)
  columns.forEach((column, index) => {
    const cx = MARGIN + 5 + index * columnWidth
    let cy = y + 13.5
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(...colors.primary)
    doc.text(column.heading.toUpperCase(), cx, cy)
    cy += 5
    for (const [label, value] of column.rows) {
      if (label) {
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(7.8)
        doc.setTextColor(...INK)
        doc.text(label, cx, cy)
        cy += 3.8
      }
      doc.setFont('helvetica', label ? 'bold' : 'normal')
      doc.setFontSize(8.3)
      doc.setTextColor(...INK)
      for (const part of doc.splitTextToSize(value, columnWidth - 4)) {
        doc.text(part, cx, cy)
        cy += 3.8
      }
      cy += 1.5
    }
  })
  doc.setLineWidth(0.2)
  doc.setTextColor(...INK)
  return y + boxHeight + 6
}

function signatureLines(doc: jsPDF, y: number, labels: [string, string]): number {
  y = ensureSpace(doc, y + 14, 10)
  const pageW = doc.internal.pageSize.getWidth()
  const width = (pageW - MARGIN * 2 - 20) / 2
  doc.setDrawColor(51, 51, 51)
  doc.setLineWidth(0.3)
  labels.forEach((label, index) => {
    const x = MARGIN + index * (width + 20)
    doc.line(x, y, x + width, y)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(...INK)
    doc.text(label, x, y + 4.5)
  })
  doc.setLineWidth(0.2)
  return y + 10
}

/** Grey footer text above a thin rule (terms, footer text, tracking link). */
function footerNotes(doc: jsPDF, y: number, lines: string[]): number {
  const text = lines.filter(Boolean)
  if (!text.length) return y
  y = ensureSpace(doc, y + 4, 12)
  doc.setDrawColor(221, 221, 221)
  doc.line(MARGIN, y, doc.internal.pageSize.getWidth() - MARGIN, y)
  return note(doc, y + 4.5, text.join('\n'), 7.6)
}

/** "Company / Page x of y" on every page, like the reference documents. */
function pageFooters(doc: jsPDF, settings: CompanySettings) {
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const count = doc.getNumberOfPages()
  for (let page = 1; page <= count; page++) {
    doc.setPage(page)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(100, 100, 100)
    doc.text(`Generated ${formatLongDate(new Date().toISOString())}`, MARGIN, pageH - 7)
    doc.text(`${settings.companyName} / Page ${page} of ${count}`, pageW - MARGIN, pageH - 7, { align: 'right' })
  }
  doc.setTextColor(...INK)
}

function shortDate(iso: string | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso.replace(/\s/, 'T'))
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}

function routeText(shipment: Shipment, settings: CompanySettings): string {
  const destination = [shipment.destinationCity, shipment.destination || settings.defaultDestinationCountry].filter(Boolean).join(', ')
  return `${shipment.origin || '—'} > ${destination || '—'}`
}

function customerLines(shipment: Shipment, customer: Customer | undefined): string[] {
  return [
    shipment.customerNameSnapshot || customer?.company || customer?.name || 'Customer',
    customer?.company && customer.name && customer.company !== customer.name ? customer.name : '',
    shipment.customerPhoneSnapshot || customer?.phone || '',
    shipment.customerEmailSnapshot || customer?.email || '',
    [customer?.address, customer?.city].map(part => part?.trim()).filter(Boolean).join(', '),
    customer?.customerCode ? `Customer No: ${customer.customerCode}` : '',
  ].filter(Boolean)
}

function cargoSummary(shipment: Shipment): string {
  return [
    shipment.description,
    `${shipment.pcs} pcs`,
    shipment.weightKg ? `${shipment.weightKg} kg` : '',
    shipment.volumeCbm ? `${shipment.volumeCbm} CBM` : '',
    shipment.cargoCategory,
  ].filter(Boolean).join(' / ')
}

/** Parties + shipment facts on the left, verification QR box on the right. Returns the y below both. */
async function partiesWithVerification(
  doc: jsPDF,
  y: number,
  columns: Array<{ heading: string; lines: string[] }>,
  facts: Array<[string, string]> | null,
  qrValue: string,
  status: string,
  statusColor?: Rgb,
): Promise<number> {
  const box = await verifyBox(doc, qrValue, y - 3, status, statusColor)
  const width = box.x - MARGIN - 5
  let left = partyColumns(doc, MARGIN, y, width, columns)
  if (facts) left = factRow(doc, MARGIN, left, width, facts)
  return Math.max(left, box.bottom) + 5
}

function statusStamp(status: string): { text: string; color: Rgb } {
  if (status === 'Paid') return { text: 'PAID', color: GOOD }
  if (status === 'Partially Paid') return { text: 'PARTIAL', color: WARN }
  return { text: 'UNPAID', color: BAD }
}

// ─── Invoice ──────────────────────────────────────────────────────────────────

export async function generateInvoicePDF(
  shipment: Shipment,
  customer: Customer | undefined,
  payments: PaymentRecord[],
  settings: CompanySettings,
  extraCharges: CargoExtraCharge[] = [],
  mode: 'download' | 'view' = 'view'
): Promise<string> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const invoiceCurrency = shipment.invoiceCurrency ?? shipment.currency
  const baseInvoiceTotal = shipment.invoiceAmount ?? shipment.totalAmount
  const financial = shipmentFinancialSummary(baseInvoiceTotal, shipment.amountPaid, extraCharges)
  const invoiceNo = shipment.invoiceNumber || shipment.trackingNumber
  const revision = shipment.invoiceRevision ?? 1
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))

  let y = documentHeader(doc, settings, logo, 'INVOICE', invoiceNo, [
    shortDate(shipment.createdAt),
    revision > 1 ? `Revision ${revision} / ${shortDate(shipment.invoiceAmendedAt || shipment.createdAt)}` : '',
  ])

  y = await partiesWithVerification(doc, y,
    [
      { heading: 'Invoiced to', lines: customerLines(shipment, customer) },
      { heading: 'Deliver to', lines: [shipment.destinationCity || '—', shipment.destination || settings.defaultDestinationCountry, shipment.serviceType] },
    ],
    [['Shipment', shipment.trackingNumber], ['Mode', shipment.shipmentType.toUpperCase()], ['Route', routeText(shipment, settings)], ['Status', shipmentStatusLabel(shipment.status)]],
    trackingVerifyUrl(shipment.trackingNumber, undefined, { invoice: shipment.invoiceNumber || undefined }),
    revision > 1 ? `Issued / Revision ${revision}` : 'Issued',
  )

  doc.setFontSize(9)
  doc.setFont('helvetica', 'bold')
  doc.text('Cargo:', MARGIN, y)
  doc.setFont('helvetica', 'normal')
  doc.text(doc.splitTextToSize(cargoSummary(shipment), pageW - MARGIN * 2 - 14), MARGIN + 12, y)
  y += 7

  // ── Cargo items: pieces charged per item show their price; the rest are
  //    covered by the weight/CBM freight below. ──
  const perItemTotal = shipment.perItemAmountUsd ?? 0
  const hasPerItem = shipment.items.some(item => item.chargeBasis === 'PER_ITEM')
  const allPerItem = hasPerItem && shipment.items.every(item => item.chargeBasis === 'PER_ITEM')
  const unitLabel = shipment.pricingUnit || 'unit'
  const cargoRows: Cell[][] = shipment.items.length > 0
    ? shipment.items.map(item => {
      const row: Cell[] = [String(item.itemNumber), item.description, `${item.quantity} ${item.unit}`]
      if (!hasPerItem) return row
      return item.chargeBasis === 'PER_ITEM'
        ? [...row, `${formatAmount(item.unitPrice ?? item.unitPriceUsd ?? 0, item.priceCurrency ?? 'USD')} / piece`, formatAmount(Number(itemLineInCurrency(item, item.priceCurrency ?? 'USD', 1)), item.priceCurrency ?? 'USD')]
        : [...row, `By ${unitLabel}`, 'In freight']
    })
    : [['1', shipment.description, `${shipment.pcs} PCS`]]
  y = sectionTitle(doc, settings, y, 'Cargo items')
  y = documentTable(doc, y,
    hasPerItem ? ['ITEM NO.', 'ITEM DESCRIPTION', 'QTY', 'CHARGED', 'AMOUNT'] : ['ITEM NO.', 'ITEM DESCRIPTION', 'QTY'],
    cargoRows,
    { rightAligned: hasPerItem ? [2, 4] : [2], widths: hasPerItem ? { 0: 22, 2: 26, 3: 34, 4: 30 } : { 0: 24, 2: 34 } })

  // ── Freight & charges ──
  const measurement = shipment.pricingUnit === 'CBM' ? shipment.volumeCbm : shipment.weightKg
  const appliedRate = shipment.appliedRateUsd ?? shipment.baseRate
  const freightAmount = baseInvoiceTotal + shipment.discount - shipment.otherCharges
  const freightLabel = allPerItem
    ? `${shipment.shipmentType} — charged per piece`
    : hasPerItem
      ? `${shipment.shipmentType} freight + items charged per piece`
      : `${shipment.shipmentType} freight`
  const chargeRows: Cell[][] = [
    [freightLabel, allPerItem ? '—' : `${measurement} ${unitLabel}`, allPerItem ? '—' : `USD ${appliedRate} / ${unitLabel}`, formatAmount(freightAmount, invoiceCurrency)],
  ]
  if (shipment.otherCharges > 0) chargeRows.push(['Other charges', '', '', formatAmount(shipment.otherCharges, invoiceCurrency)])
  if (shipment.discount > 0) chargeRows.push([`Discount${shipment.discountReason ? ` (${shipment.discountReason})` : ''}`, '', '', formatAmount(-shipment.discount, invoiceCurrency)])
  extraCharges
    .filter(charge => charge.status === 'ACTIVE' && charge.direction === 'billable_to_customer')
    .forEach(charge => chargeRows.push([
      charge.chargeType === 'other' ? charge.customLabel || 'Other' : CARGO_EXTRA_CHARGE_LABELS[charge.chargeType],
      '', '', formatAmount(charge.amount, charge.currency),
    ]))
  const totalIndex = chargeRows.length
  chargeRows.push(
    [{ content: 'TOTAL', colSpan: 3 }, formatAmount(financial.totalDue, invoiceCurrency)],
    [{ content: 'Paid', colSpan: 3 }, formatAmount(shipment.amountPaid, invoiceCurrency)],
    [{ content: 'BALANCE DUE', colSpan: 3 }, formatAmount(Math.max(0, financial.balance), invoiceCurrency)],
  )
  y = sectionTitle(doc, settings, y, 'Freight & charges')
  y = note(doc, y + 1.5, 'Freight is billed by CBM or kg. Cargo items are listed separately.')
  y = documentTable(doc, y - 1,
    ['DESCRIPTION', 'QTY', 'BILLED RATE', `AMOUNT (${invoiceCurrency})`],
    chargeRows,
    { rightAligned: [1, 2, 3], widths: { 1: 26, 2: 34, 3: 38 }, totalRows: [totalIndex, totalIndex + 2] })

  const notes: string[] = []
  if (hasPerItem) notes.push(`Includes items charged per piece: ${formatAmount(perItemTotal, 'USD')}.`)
  if (invoiceCurrency !== 'USD' && shipment.selectedExchangeRate) {
    notes.push(`Freight rates are quoted in USD. Exchange rate applied to this invoice: 1 USD = ${shipment.selectedExchangeRate} ${invoiceCurrency}${shipment.exchangeRateDate ? ` (${shipment.exchangeRateDate})` : ''}. Base amount in USD: ${formatAmount(shipment.baseAmountUsd ?? shipment.baseRate, 'USD')}.`)
  }
  if (notes.length) y = note(doc, y, notes.join(' '), 8)

  const paid = statusStamp(financial.paymentStatus)
  y = ensureSpace(doc, y, 14)
  stamp(doc, paid.text, paid.color, pageW - MARGIN, y + 6)
  y += 14

  // ── Transactions ──
  const postedPayments = payments.filter(payment => payment.status === 'POSTED' || payment.status === undefined)
  if (postedPayments.length) {
    y = sectionTitle(doc, settings, y, 'Payments received')
    y = documentTable(doc, y,
      ['DATE', 'METHOD', 'RECEIPT NO.', 'AMOUNT'],
      postedPayments.map(payment => [shortDate(payment.date), payment.method, payment.receiptNumber, formatAmount(payment.amount, payment.currency)]),
      { rightAligned: [3], widths: { 0: 32, 3: 38 } })
  }

  y = paymentInformation(doc, settings, y)
  y = signatureLines(doc, y, ['Authorised signature & stamp', 'Customer signature'])
  footerNotes(doc, y, [settings.invoiceFooter, settings.termsAndConditions, `Track: ${trackingVerifyUrl(shipment.trackingNumber)}`])
  pageFooters(doc, settings)

  if (mode === 'download') {
    doc.save(`invoice-${shipment.trackingNumber}-r${revision}.pdf`)
    return ''
  }
  return blobUrl(doc)
}

// ─── Shipping Label ────────────────────────────────────────────────────────────

export async function printShippingLabel(
  shipment: Shipment,
  customer: Customer | undefined,
  settings: CompanySettings,
  mode: 'download' | 'view' = 'download'
): Promise<string> {
  if (settings.shippingLabelSize === 'roll') return printRollShippingLabel(shipment, customer, settings, mode)
  // 152 x 101 mm sticker: black on white with a heavy border, large type for
  // the warehouse and one QR (the tracking-verify link) on the right.
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [152, 101] })
  const fit = (value: string, size: number, maxWidth: number) => {
    doc.setFontSize(size)
    let text = value
    while (text.length > 1 && doc.getTextWidth(text) > maxWidth) text = text.slice(0, -1)
    return text === value ? text : `${text.slice(0, -1)}…`
  }
  doc.setDrawColor(0, 0, 0)
  doc.setLineWidth(0.9)
  doc.roundedRect(4, 4, 144, 93, 2.5, 2.5)
  doc.setTextColor(0, 0, 0)
  const textWidth = 92
  doc.setFont('helvetica', 'bold')
  doc.text(fit(settings.companyName.toUpperCase(), 19, textWidth), 9, 16, { charSpace: 0.4 })
  doc.setFont('courier', 'bold')
  doc.text(fit(shipment.trackingNumber, 16, textWidth), 9, 26)
  doc.setFont('helvetica', 'bold')
  doc.text(fit(`${(shipment.destinationCity || shipment.destination || '').toUpperCase()} · ${shipment.shipmentType.toUpperCase()}`.replace(/·/g, '/'), 14, textWidth), 9, 36)
  doc.text(fit(`${shipment.pcs} PIECES`, 14, textWidth), 9, 45)

  const labelQr = await qrPngDataUrl(trackingVerifyUrl(shipment.trackingNumber), 240)
  if (labelQr) doc.addImage(labelQr, 'PNG', 107, 9, 36, 36)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(6.5)
  doc.text('Scan to track', 125, 48, { align: 'center' })

  doc.setLineWidth(0.4)
  doc.line(9, 52, 143, 52)
  const cols: Array<[string, string]> = [
    ['FROM', shipment.origin || '—'],
    ['WEIGHT', `${shipment.weightKg} kg`],
    ['VOLUME', `${shipment.volumeCbm} cbm`],
    ['TYPE', shipment.cargoCategory || '—'],
  ]
  cols.forEach(([label, value], index) => {
    const x = 9 + index * 34
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.text(label, x, 58)
    doc.text(fit(value, 10, 32), x, 64)
  })
  doc.line(9, 68, 143, 68)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7)
  doc.text('CONSIGNEE', 9, 74)
  doc.text(fit(customer?.company || customer?.name || shipment.customerNameSnapshot || 'N/A', 13, 130), 9, 81)
  doc.setFont('helvetica', 'normal')
  doc.text(fit([customer?.name !== customer?.company ? customer?.name : '', customer?.phone || shipment.customerPhoneSnapshot].filter(Boolean).join(' | '), 10, 130), 9, 87)
  doc.setFontSize(6)
  doc.setTextColor(90, 90, 90)
  doc.text(`Printed: ${new Date().toLocaleDateString()}`, 143, 93, { align: 'right' })
  doc.setTextColor(0, 0, 0)

  if (mode === 'view') return blobUrl(doc)
  doc.save(`label-${shipment.trackingNumber}.pdf`)
  return ''
}

/**
 * Compact shipping label for the office's thermal label roll (for example
 * 80 x 50mm). Drawn on an 80 x 50 grid and scaled to the configured label;
 * each PDF page is label height + gap because receipt-style thermal printers
 * cannot detect the gap between labels. Pure black prints cleanly on thermal
 * paper, so this layout does not use brand colours.
 */
async function printRollShippingLabel(
  shipment: Shipment,
  customer: Customer | undefined,
  settings: CompanySettings,
  mode: 'download' | 'view',
): Promise<string> {
  const width = settings.labelWidthMm
  const height = settings.labelHeightMm
  const gap = settings.labelGapMm
  const doc = new jsPDF({ orientation: width > height + gap ? 'landscape' : 'portrait', unit: 'mm', format: [width, height + gap] })
  const sx = width / 80
  const sy = height / 50
  const fs = Math.min(sx, sy)
  // Keep content inside the ~72mm a receipt-style printer can reach.
  const left = Math.max(3, (width - 72) / 2 + 1) / sx
  const right = 80 - left
  const X = (x: number) => x * sx
  const Y = (y: number) => y * sy
  const fit = (text: string, maxWidth: number) => {
    let value = text
    while (value.length > 1 && doc.getTextWidth(value) > X(maxWidth)) value = value.slice(0, -1)
    return value === text ? value : `${value.slice(0, -1)}…`
  }
  const text = (value: string, x: number, y: number, size: number, style: 'bold' | 'normal', maxWidth = right - x) => {
    doc.setFontSize(size * fs)
    doc.setFont('helvetica', style)
    doc.text(fit(value, maxWidth), X(x), Y(y))
  }

  doc.setFillColor(0, 0, 0)
  doc.rect(0, 0, width, Y(9), 'F')
  doc.setTextColor(255, 255, 255)
  text(settings.companyName, left, 4.6, 8, 'bold')
  text('SHIPPING LABEL', left, 7.6, 5, 'normal')
  doc.setTextColor(0, 0, 0)

  const qrSize = 19
  const qrX = right - qrSize
  text(shipment.trackingNumber, left, 14, 9, 'bold', qrX - left - 1)
  doc.setFillColor(0, 0, 0)
  doc.roundedRect(X(left), Y(15.6), X(20), Y(4.4), 0.8, 0.8, 'F')
  doc.setTextColor(255, 255, 255)
  text(shipment.shipmentType.toUpperCase(), left + 1.5, 18.7, 5.5, 'bold', 18)
  doc.setTextColor(0, 0, 0)

  const labelQr = await qrPngDataUrl(trackingVerifyUrl(shipment.trackingNumber), 160)
  if (labelQr) doc.addImage(labelQr, 'PNG', X(qrX), Y(10.5), X(qrSize) * Math.min(1, sy / sx), X(qrSize) * Math.min(1, sy / sx))

  text('FROM:', left, 24.5, 6, 'bold')
  text(shipment.origin, left + 9, 24.5, 6.5, 'normal', qrX - left - 10)
  text('TO:', left, 29, 6, 'bold')
  text(`${shipment.destinationCity}, ${shipment.destination || settings.defaultDestinationCountry}`, left + 9, 29, 6.5, 'normal', qrX - left - 10)

  doc.setDrawColor(0, 0, 0)
  doc.setLineWidth(0.2)
  doc.line(X(left), Y(31.5), X(right), Y(31.5))
  const column = (right - left) / 3
  text(`${shipment.weightKg} kg`, left, 35.5, 7, 'bold', column - 1)
  text(`${shipment.volumeCbm} cbm`, left + column, 35.5, 7, 'bold', column - 1)
  text(`${shipment.pcs} pcs`, left + column * 2, 35.5, 7, 'bold', column - 1)
  doc.line(X(left), Y(37.5), X(right), Y(37.5))

  text('CONSIGNEE', left, 41, 5, 'bold')
  text(customer?.company || customer?.name || 'N/A', left, 44.6, 7, 'bold')
  text(customer ? [customer.name, customer.phone].filter(Boolean).join(' | ') : '', left, 48, 6, 'normal')

  if (mode === 'view') return blobUrl(doc)
  doc.save(`label-${shipment.trackingNumber}.pdf`)
  return ''
}

// ─── Payment Receipt ───────────────────────────────────────────────────────────

export async function printPaymentReceipt(
  payment: PaymentRecord,
  shipment: Shipment,
  customer: Customer | undefined,
  settings: CompanySettings,
  allPayments: PaymentRecord[],
  extraCharges: CargoExtraCharge[] = [],
  mode: 'download' | 'view' = 'download'
): Promise<string> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const invoiceCurrency = shipment.invoiceCurrency ?? shipment.currency
  const invoiceTotal = shipment.invoiceAmount ?? shipment.totalAmount
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))
  const voided = payment.status === 'VOIDED' || payment.status === 'REFUNDED'
  let y = documentHeader(doc, settings, logo, 'PAYMENT RECEIPT', payment.receiptNumber, [shortDate(payment.date)])

  const totalPaid = allPayments
    .filter(p => p.shipmentId === shipment.id && (p.status === 'POSTED' || p.status === undefined))
    .reduce((sum, candidate) => sum + candidate.amount, 0)
  const financial = shipmentFinancialSummary(invoiceTotal, totalPaid, extraCharges)
  const balance = Math.max(0, financial.balance)

  const box = await verifyBox(doc,
    trackingVerifyUrl(shipment.trackingNumber, undefined, { receipt: payment.receiptNumber }),
    y - 3,
    voided ? (payment.status === 'REFUNDED' ? 'Refunded' : 'Void') : 'Issued',
    voided ? BAD : GOOD)
  const rows: Array<[string, string, ('total' | 'alert')?]> = [
    ['Received from', [customer?.company || shipment.customerNameSnapshot || customer?.name || 'Customer', customer?.customerCode ? `(${customer.customerCode})` : ''].filter(Boolean).join(' ')],
    ...(customer?.name && customer.company && customer.name !== customer.company ? [['Contact', customer.name] as [string, string]] : []),
    ['Shipment', `${shipment.trackingNumber} / ${routeText(shipment, settings)}`],
    ['Invoice', shipment.invoiceNumber || shipment.trackingNumber],
    ['For', 'Freight and charges'],
    ['Method', [payment.method, payment.note].filter(Boolean).join(' / ')],
    ...(payment.kind === 'FROM_ADVANCE' ? [['Paid from', 'Advance received earlier'] as [string, string]] : []),
    ...(payment.receivedCurrency && payment.receivedCurrency !== payment.currency ? [[payment.kind === 'FROM_ADVANCE' ? 'Advance used' : 'Received', `${formatAmount(payment.receivedAmount ?? 0, payment.receivedCurrency)}${payment.receivedRate ? ` at ${payment.receivedRate.toLocaleString('en-US')}` : ''}`] as [string, string]] : []),
    ['AMOUNT', formatAmount(payment.amount, payment.currency), 'total'],
    ...(payment.currency !== invoiceCurrency && payment.exchangeRate ? [['Exchange rate', `1 USD = ${payment.exchangeRate} ${payment.currency}`] as [string, string]] : []),
    ['Invoice total', formatAmount(financial.totalDue, invoiceCurrency)],
    ['Total paid to date', formatAmount(totalPaid, invoiceCurrency)],
    ['Balance after payment', formatAmount(balance, invoiceCurrency), balance > 0.005 ? 'alert' : undefined],
    ['Payment status', financial.paymentStatus],
  ]
  y = Math.max(keyValueTable(doc, y, box.x - MARGIN - 6, rows), box.bottom + 4)
  if (voided) stamp(doc, payment.status === 'REFUNDED' ? 'REFUNDED' : 'VOID', BAD, pageW - MARGIN, y + 6)
  else stamp(doc, 'RECEIVED', GOOD, pageW - MARGIN, y + 6)
  y += 8
  y = signatureLines(doc, y, [`Received by: ${payment.createdBy || ''}`, 'Customer signature'])
  footerNotes(doc, y, [settings.receiptFooter, settings.termsAndConditions, `Track: ${trackingVerifyUrl(shipment.trackingNumber)}`])
  pageFooters(doc, settings)

  if (mode === 'view') return blobUrl(doc)
  doc.save(`receipt-${payment.receiptNumber}.pdf`)
  return ''
}

/** Receipt for money a customer paid before any invoice needed it. */
export async function printAdvanceReceipt(payment: PaymentRecord, customer: Customer, settings: CompanySettings, mode: 'download' | 'view' = 'download'): Promise<string> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))
  const voided = payment.status === 'VOIDED' || payment.status === 'REFUNDED'
  let y = documentHeader(doc, settings, logo, 'ADVANCE RECEIPT', payment.receiptNumber, [shortDate(payment.date)])
  y = keyValueTable(doc, y, pageW - MARGIN * 2, [
    ['Received from', [customer.company || customer.name, customer.customerCode ? `(${customer.customerCode})` : ''].filter(Boolean).join(' ')],
    ['For', 'Advance payment, to be used on later invoices'],
    ['Method', [payment.method, payment.note].filter(Boolean).join(' / ')],
    ['AMOUNT', formatAmount(payment.amount, payment.currency), 'total'],
  ])
  stamp(doc, voided ? (payment.status === 'REFUNDED' ? 'REFUNDED' : 'VOID') : 'RECEIVED', voided ? BAD : GOOD, pageW - MARGIN, y + 6)
  y = signatureLines(doc, y + 8, [`Received by: ${payment.createdBy || ''}`, 'Customer signature'])
  footerNotes(doc, y, [settings.receiptFooter, settings.termsAndConditions])
  pageFooters(doc, settings)
  if (mode === 'view') return blobUrl(doc)
  doc.save(`receipt-${payment.receiptNumber}.pdf`)
  return ''
}

// ─── Packing List ──────────────────────────────────────────────────────────────

export async function buildPackingListPDF(
  pl: PackingList,
  shipments: Shipment[],
  boxes: PackingBox[],
  allocations: PackingAllocation[],
  customers: Customer[],
  settings: CompanySettings,
): Promise<jsPDF> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))
  const colors = documentColors(settings)
  let y = documentHeader(doc, settings, logo, 'PACKING LIST', pl.listId, [shortDate(pl.createdAt)])

  const contexts = allocationContexts(pl.id, boxes, allocations, shipments, customers)
  const listBoxes = boxes.filter(box => box.packingListId === pl.id).sort((a, b) => a.boxNumber - b.boxNumber)
  const usedBoxes = listBoxes.filter(box => contexts.some(context => context.box.id === box.id))
  const trackingNumbers = [...new Set((contexts.length ? contexts.map(context => context.shipment) : shipments).map(shipment => shipment.trackingNumber))]

  const box = await verifyBox(doc, `${settings.companyName} PACKING LIST ${pl.listId}`, y - 3,
    pl.status === 'Draft' ? 'Draft' : pl.status === 'Dispatched' ? 'Dispatched' : 'Closed',
    pl.status === 'Draft' ? WARN : GOOD)
  const width = box.x - MARGIN - 5
  y = factRow(doc, MARGIN, y - 3, width, [['Packing List No.', pl.listId], ['Date', shortDate(pl.createdAt)], ['Status', pl.status.toUpperCase()]])
  y = factRow(doc, MARGIN, y, width, [['Route', `${pl.origin || '—'} > ${pl.destination || '—'}`], ['Type', pl.shipmentType || '—'], ['Total Boxes', String(contexts.length ? usedBoxes.length : listBoxes.length)]])
  y = factRow(doc, MARGIN, y, width, [
    ['Prepared / Closed By', [pl.closedBy, pl.closedAt && shortDate(pl.closedAt)].filter(Boolean).join(' / ') || '—'],
    ['Dispatched', pl.dispatchedAt ? shortDate(pl.dispatchedAt) : '—'],
  ])
  y = Math.max(y, box.bottom) + 4
  doc.setFontSize(8.8)
  doc.setFont('helvetica', 'bold')
  doc.text('Shipments:', MARGIN, y)
  doc.setFont('courier', 'normal')
  const shipmentText = doc.splitTextToSize(trackingNumbers.join(', ') || '—', doc.internal.pageSize.getWidth() - MARGIN * 2 - 20)
  doc.text(shipmentText, MARGIN + 19, y)
  y += shipmentText.length * 4 + 3
  if (pl.status === 'Draft') y = note(doc, y, 'DRAFT — this list can still change until it is closed.', 8)

  const totalsByUnit = new Map<string, number>()
  const unitsText = (totals: Map<string, number>) => [...totals].map(([unit, quantity]) => `${formatPackingQuantity(quantity)} ${unit}`).join(' | ')
  if (contexts.length > 0) {
    for (const listBox of usedBoxes) {
      const boxContexts = contexts.filter(context => context.box.id === listBox.id)
      const boxTotals = new Map<string, number>()
      y = sectionTitle(doc, settings, y + 2, `Box ${String(listBox.boxNumber).padStart(3, '0')}`)
      y = documentTable(doc, y,
        ['ITEM NO. (SHIPMENT NO.)', 'ITEM DESCRIPTION', 'CUSTOMER', 'QTY'],
        boxContexts.map(context => {
          totalsByUnit.set(context.item.unit, (totalsByUnit.get(context.item.unit) || 0) + context.allocation.quantity)
          boxTotals.set(context.item.unit, (boxTotals.get(context.item.unit) || 0) + context.allocation.quantity)
          const customerName = context.customer?.company || context.customer?.name || context.shipment.customerNameSnapshot || 'Customer'
          return [
            [context.item.itemCode, context.shipment.trackingNumber].filter(Boolean).join('\n'),
            context.item.description,
            customerName,
            `${formatPackingQuantity(context.allocation.quantity)} ${context.item.unit}`,
          ]
        }),
        { rightAligned: [3], widths: { 0: 48, 2: 42, 3: 28 }, fontSize: 8.5 })
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9)
      doc.text(`Total Qty in Box: ${unitsText(boxTotals)}`, MARGIN, y)
      y += 6
    }
  } else {
    const totals = shipments.reduce((acc, shipment) => ({ kg: acc.kg + shipment.weightKg, cbm: acc.cbm + shipment.volumeCbm, pcs: acc.pcs + shipment.pcs }), { kg: 0, cbm: 0, pcs: 0 })
    const rows: Cell[][] = shipments.map(shipment => [shipment.trackingNumber, shipment.description, shipment.destinationCity, `${shipment.weightKg} kg`, `${shipment.volumeCbm} cbm`, `${shipment.pcs} pcs`])
    rows.push(['', 'TOTALS', '', `${totals.kg} kg`, `${totals.cbm.toFixed(2)} cbm`, `${totals.pcs} pcs`])
    y = sectionTitle(doc, settings, y + 2, 'Shipments')
    y = documentTable(doc, y, ['SHIPMENT NO.', 'DESCRIPTION', 'DESTINATION', 'WEIGHT', 'VOLUME', 'PIECES'], rows,
      { rightAligned: [3, 4, 5], totalRows: [rows.length - 1], fontSize: 8.3 })
  }

  // ── Summary: brand rule above bold totals ──
  y = ensureSpace(doc, y + 2, 26)
  doc.setDrawColor(...colors.primary)
  doc.setLineWidth(0.7)
  doc.line(MARGIN, y, doc.internal.pageSize.getWidth() - MARGIN, y)
  doc.setLineWidth(0.2)
  y += 6
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  const summary = contexts.length
    ? [
      `Total Boxes: ${usedBoxes.length}`,
      `Total Customers: ${new Set(contexts.map(context => context.customer?.id || context.shipment.customerId)).size}`,
      `Total Item Types: ${new Set(contexts.map(context => context.item.id)).size}`,
      `Total Packed Quantity: ${unitsText(totalsByUnit)}`,
    ]
    : [`Total Shipments: ${shipments.length}`]
  summary.forEach(line => { doc.text(line, MARGIN, y); y += 5 })

  if (settings.packingListFooter) y = footerNotes(doc, y, [settings.packingListFooter])
  signatureLines(doc, y, ['Prepared by', 'Authorised by'])
  pageFooters(doc, settings)
  return doc
}

export async function printPackingList(
  pl: PackingList,
  shipments: Shipment[],
  boxes: PackingBox[],
  allocations: PackingAllocation[],
  customers: Customer[],
  settings: CompanySettings,
  mode: 'download' | 'view' = 'download'
): Promise<string> {
  const doc = await buildPackingListPDF(pl, shipments, boxes, allocations, customers, settings)
  if (mode === 'view') return blobUrl(doc)
  doc.save(`packing-list-${pl.listId}.pdf`)
  return ''
}

// ─── Goods Received Note (shipment receipt) ───────────────────────────────────

export async function printShipmentReceipt(
  shipment: Shipment,
  customer: Customer | undefined,
  payments: PaymentRecord[],
  settings: CompanySettings,
  extraCharges: CargoExtraCharge[] = [],
  mode: 'download' | 'view' = 'download'
): Promise<string> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const invoiceCurrency = shipment.invoiceCurrency ?? shipment.currency
  const baseInvoiceTotal = shipment.invoiceAmount ?? shipment.totalAmount
  const financial = shipmentFinancialSummary(baseInvoiceTotal, shipment.amountPaid, extraCharges)
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))
  let y = documentHeader(doc, settings, logo, 'GOODS RECEIVED NOTE', shipment.trackingNumber, [shortDate(shipment.createdAt), shipment.origin])

  y = await partiesWithVerification(doc, y,
    [
      { heading: 'Customer', lines: customerLines(shipment, customer) },
      { heading: 'Deliver to', lines: [shipment.destinationCity || '—', shipment.destination || settings.defaultDestinationCountry, shipment.serviceType] },
    ],
    [['Shipment', shipment.trackingNumber], ['Mode', shipment.shipmentType.toUpperCase()], ['Route', routeText(shipment, settings)], ['Status', shipmentStatusLabel(shipment.status)]],
    trackingVerifyUrl(shipment.trackingNumber),
    'Issued',
  )

  doc.setFontSize(9)
  doc.setFont('helvetica', 'bold')
  doc.text('Cargo:', MARGIN, y)
  doc.setFont('helvetica', 'normal')
  doc.text(doc.splitTextToSize(`${shipment.description}${shipment.cargoCategory ? ` / ${shipment.cargoCategory}` : ''}`, 160), MARGIN + 12, y)
  y += 5
  doc.setFont('helvetica', 'bold')
  doc.text('Shipment Date:', MARGIN, y)
  doc.setFont('helvetica', 'normal')
  doc.text(shortDate(shipment.createdAt), MARGIN + 25, y)
  y += 7

  y = sectionTitle(doc, settings, y, 'Cargo items')
  y = documentTable(doc, y, ['ITEM NO.', 'ITEM DESCRIPTION', 'QTY'],
    shipment.items.length
      ? shipment.items.map(item => [String(item.itemNumber), item.description, `${item.quantity} ${item.unit}`])
      : [['1', shipment.description, `${shipment.pcs} PCS`]],
    { rightAligned: [2], widths: { 0: 24, 2: 34 } })

  y = sectionTitle(doc, settings, y, 'Received packages & measurements')
  y = documentTable(doc, y, ['PIECES', 'WEIGHT (KG)', 'VOLUME (CBM)', 'CATEGORY'],
    [[String(shipment.pcs), String(shipment.weightKg), String(shipment.volumeCbm), shipment.cargoCategory || '—']],
    { rightAligned: [0, 1, 2] })
  y = note(doc, y, 'This note acknowledges receipt of the goods described above. Measurements, where recorded, are the basis of the invoice.', 8)
  y += 2

  const chargeRows: Cell[][] = [
    ...shipment.items
      .filter(item => item.chargeBasis === 'PER_ITEM')
      .map(item => [`${item.description}: ${item.quantity} × ${formatAmount(item.unitPrice ?? item.unitPriceUsd ?? 0, item.priceCurrency ?? 'USD')} per piece`, formatAmount(Number(itemLineInCurrency(item, item.priceCurrency ?? 'USD', 1)), item.priceCurrency ?? 'USD')] as Cell[]),
    ['Base amount (USD)', formatAmount(shipment.baseAmountUsd ?? shipment.baseRate, 'USD')],
    ['Base invoice', formatAmount(financial.baseShipmentCharges, invoiceCurrency)],
    ...extraCharges
      .filter(charge => charge.status === 'ACTIVE' && charge.direction === 'billable_to_customer')
      .map(charge => [charge.chargeType === 'other' ? charge.customLabel || 'Other' : CARGO_EXTRA_CHARGE_LABELS[charge.chargeType], formatAmount(charge.amount, charge.currency)] as Cell[]),
  ]
  const totalIndex = chargeRows.length
  chargeRows.push(
    ['TOTAL', formatAmount(financial.totalDue, invoiceCurrency)],
    ['Paid', formatAmount(shipment.amountPaid, invoiceCurrency)],
    ['BALANCE DUE', formatAmount(Math.max(0, financial.balance), invoiceCurrency)],
  )
  y = sectionTitle(doc, settings, y, 'Charges')
  y = documentTable(doc, y, ['DESCRIPTION', `AMOUNT (${invoiceCurrency})`], chargeRows,
    { rightAligned: [1], widths: { 1: 44 }, totalRows: [totalIndex, totalIndex + 2] })

  const postedPayments = payments.filter(payment => payment.status === 'POSTED' || payment.status === undefined)
  if (postedPayments.length > 0) {
    y = sectionTitle(doc, settings, y, 'Payments received')
    y = documentTable(doc, y, ['RECEIPT NO.', 'DATE', 'METHOD', 'AMOUNT', 'NOTE'],
      postedPayments.map(p => [p.receiptNumber, shortDate(p.date), p.method, formatAmount(p.amount, p.currency), p.note || '']),
      { rightAligned: [3], fontSize: 8.3 })
  }

  y = signatureLines(doc, y, ['Measured / received by', 'Delivered by (customer)'])
  footerNotes(doc, y, [settings.termsAndConditions, `Track: ${trackingVerifyUrl(shipment.trackingNumber)}`])
  pageFooters(doc, settings)

  if (mode === 'view') return blobUrl(doc)
  doc.save(`shipment-${shipment.trackingNumber}.pdf`)
  return ''
}

// ─── Customer Statement ───────────────────────────────────────────────────────

export interface StatementShipmentRow {
  shipment: Shipment
  currency: Currency
  totalDue: number
  paid: number
  balance: number
  voided: boolean
}

/**
 * A customer's account statement: every shipment with what was invoiced,
 * paid and is still owed, totals and age of the debt per currency, and the
 * payments received. Voided shipments are left out.
 */
export async function generateCustomerStatementPDF(
  customer: Customer,
  rows: StatementShipmentRow[],
  payments: PaymentRecord[],
  settings: CompanySettings,
  today: string,
  mode: 'download' | 'view' = 'download',
): Promise<string> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))
  let y = documentHeader(doc, settings, logo, 'STATEMENT', customer.customerCode || customer.name, [shortDate(today)])
  y = partyColumns(doc, MARGIN, y, doc.internal.pageSize.getWidth() - MARGIN * 2, [
    { heading: 'Customer', lines: [customer.company || customer.name, customer.company && customer.name !== customer.company ? customer.name : '', customer.phone, customer.email, [customer.address, customer.city].map(part => part?.trim()).filter(Boolean).join(', ')] },
    { heading: 'Statement', lines: [`Date: ${shortDate(today)}`, customer.customerCode ? `Customer No: ${customer.customerCode}` : ''] },
  ]) + 2

  const live = rows.filter(row => !row.voided)
  const sorted = [...live].sort((a, b) => a.shipment.createdAt.localeCompare(b.shipment.createdAt))
  y = sectionTitle(doc, settings, y, 'Shipments')
  y = documentTable(doc, y,
    ['DATE', 'SHIPMENT NO.', 'INVOICE NO.', 'STATUS', 'INVOICED', 'PAID', 'BALANCE', 'DAYS'],
    sorted.map(row => [
      shortDate(row.shipment.createdAt),
      row.shipment.trackingNumber,
      row.shipment.invoiceNumber || '—',
      shipmentStatusLabel(row.shipment.status),
      formatAmount(row.totalDue, row.currency),
      formatAmount(row.paid, row.currency),
      formatAmount(Math.max(0, row.balance), row.currency),
      row.balance > 0.005 ? String(Math.max(0, daysBetween(row.shipment.createdAt, today))) : '',
    ]),
    { rightAligned: [4, 5, 6, 7], fontSize: 7.6 })

  const currencies = [...new Set(live.map(row => row.currency))]
  if (currencies.length) {
    const totals: Cell[][] = currencies.map(currency => {
      const own = live.filter(row => row.currency === currency)
      const sum = (pick: (row: StatementShipmentRow) => number) => own.reduce((total, row) => total + pick(row), 0)
      return [currency, formatAmount(sum(row => row.totalDue), currency), formatAmount(sum(row => row.paid), currency), formatAmount(sum(row => Math.max(0, row.balance)), currency)]
    })
    y = sectionTitle(doc, settings, y, 'Totals')
    y = documentTable(doc, y, ['CURRENCY', 'TOTAL INVOICED', 'TOTAL PAID', 'AMOUNT OWED'], totals,
      { rightAligned: [1, 2, 3], totalRows: totals.map((_, index) => index) })
  }

  const aging = agingByCurrency(live.map(row => ({ balance: row.balance, currency: row.currency, since: row.shipment.createdAt })), today)
  const agingRows = (Object.entries(aging) as Array<[Currency, Record<AgingBucket, number>]>)
    .map(([currency, line]) => [currency, ...AGING_BUCKETS.map(bucket => line[bucket] ? formatAmount(line[bucket], currency) : '—')])
  if (agingRows.length) {
    y = sectionTitle(doc, settings, y, 'Unpaid for')
    y = documentTable(doc, y, ['CURRENCY', ...AGING_BUCKETS.map(bucket => `${bucket} DAYS`)], agingRows,
      { rightAligned: AGING_BUCKETS.map((_, index) => index + 1), fontSize: 8 })
  }

  const posted = payments
    .filter(payment => !payment.status || payment.status === 'POSTED')
    .sort((a, b) => a.date.localeCompare(b.date))
  if (posted.length) {
    const tracking = new Map(rows.map(row => [row.shipment.id, row.shipment.trackingNumber]))
    y = sectionTitle(doc, settings, y, 'Payments received')
    y = documentTable(doc, y, ['DATE', 'RECEIPT NO.', 'SHIPMENT NO.', 'METHOD', 'AMOUNT'],
      posted.map(payment => [
        shortDate(payment.date), payment.receiptNumber,
        tracking.get(payment.shipmentId ?? '') || payment.shipmentTrackingSnapshot || '—',
        payment.method, formatAmount(payment.amount, payment.currency),
      ]),
      { rightAligned: [4], fontSize: 7.8 })
  }

  paymentInformation(doc, settings, y)
  pageFooters(doc, settings)

  if (mode === 'view') return blobUrl(doc)
  doc.save(`statement-${customer.customerCode || customer.id}-${today}.pdf`)
  return ''
}

// ─── Consolidated Statement ───────────────────────────────────────────────────

/**
 * One statement for a chosen period: balance brought forward, everything
 * billed and paid with a running balance, the closing balance, and the
 * invoices still unpaid on the last day. Each currency is kept separate.
 */
export async function generateConsolidatedStatementPDF(
  customer: Customer,
  entries: LedgerEntry[],
  period: { from: string; to: string },
  settings: CompanySettings,
  today: string,
): Promise<string> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))
  const lastDay = period.to || today
  const ledgers = currencyLedgers(entries, period)
  const firstDay = period.from || entries[0]?.date || lastDay
  let y = documentHeader(doc, settings, logo, 'STATEMENT', customer.customerCode || customer.name, [shortDate(today)])
  y = partyColumns(doc, MARGIN, y, doc.internal.pageSize.getWidth() - MARGIN * 2, [
    { heading: 'Customer', lines: [customer.company || customer.name, customer.company && customer.name !== customer.company ? customer.name : '', customer.phone, customer.email, [customer.address, customer.city].map(part => part?.trim()).filter(Boolean).join(', ')] },
    { heading: 'Consolidated statement', lines: [`${shortDate(firstDay)} to ${shortDate(lastDay)}`, `Issued: ${shortDate(today)}`, customer.customerCode ? `Customer No: ${customer.customerCode}` : ''] },
  ]) + 2

  y = sectionTitle(doc, settings, y, 'Summary')
  y = documentTable(doc, y, ['CURRENCY', 'OPENING BALANCE', 'INVOICES', 'EXTRA CHARGES', 'PAID', 'CLOSING BALANCE'],
    ledgers.length
      ? ledgers.map(ledger => [ledger.currency, formatBalance(ledger.opening, ledger.currency), formatAmount(ledger.invoiced, ledger.currency), formatAmount(ledger.charges, ledger.currency), formatAmount(ledger.paid, ledger.currency), formatBalance(ledger.closing, ledger.currency)])
      : [[{ content: 'No transactions up to this date.', colSpan: 6, styles: { halign: 'center', textColor: MUTED } }]],
    { rightAligned: ledgers.length ? [1, 2, 3, 4, 5] : undefined, totalRows: ledgers.map((_, index) => index), fontSize: 8.3 })
  if (ledgers.some(ledger => ledger.opening < 0 || ledger.closing < 0 || ledger.entries.some(entry => entry.balance < 0))) {
    y = note(doc, y, 'CR = credit: the customer has paid more than was billed up to that point.')
  }

  for (const section of ledgers.length ? ledgerSections(ledgers, period.from) : []) {
    y = sectionTitle(doc, settings, y, section.title ?? '')
    // Invoice / receipt and shipment number share a column so neither is broken over two lines.
    y = documentTable(doc, y, ['DATE', 'REFERENCE / SHIPMENT', 'DESCRIPTION', 'DEBIT', 'CREDIT', 'BALANCE'],
      section.rows.map(([date, reference, shipment, ...rest]) => [date && shortDate(date), [...new Set([reference, shipment])].filter(Boolean).join('\n'), ...rest]),
      { rightAligned: [3, 4, 5], totalRows: section.totalRows, fontSize: 7.8, widths: { 0: 21, 1: 38, 3: 27, 4: 27, 5: 30 } })
  }

  const unpaid = openInvoices(entries, lastDay)
  if (unpaid.length) {
    y = sectionTitle(doc, settings, y, `Unpaid invoices on ${shortDate(lastDay)}`)
    y = documentTable(doc, y, ['DATE', 'SHIPMENT NO.', 'INVOICE NO.', 'BILLED', 'PAID', 'BALANCE', 'DAYS'],
      unpaid.map(row => [shortDate(row.date), row.trackingNumber, row.invoiceNumber || '—', formatAmount(row.billed, row.currency), formatAmount(row.paid, row.currency), formatAmount(row.balance, row.currency), String(Math.max(0, daysBetween(row.date, lastDay)))]),
      { rightAligned: [3, 4, 5, 6], fontSize: 7.6 })
    const aging = agingByCurrency(unpaid.map(row => ({ balance: row.balance, currency: row.currency, since: row.date })), lastDay)
    y = sectionTitle(doc, settings, y, 'Unpaid for')
    y = documentTable(doc, y, ['CURRENCY', ...AGING_BUCKETS.map(bucket => `${bucket} DAYS`)],
      (Object.entries(aging) as Array<[Currency, Record<AgingBucket, number>]>).map(([currency, line]) => [currency, ...AGING_BUCKETS.map(bucket => line[bucket] ? formatAmount(line[bucket], currency) : '—')]),
      { rightAligned: AGING_BUCKETS.map((_, index) => index + 1), fontSize: 8 })
  }

  paymentInformation(doc, settings, y)
  pageFooters(doc, settings)
  return blobUrl(doc)
}

// ─── Combined Invoice ─────────────────────────────────────────────────────────

/**
 * One invoice for several of a customer's unpaid shipment invoices. The lines
 * and totals are the snapshot saved when it was issued, so a reprint always
 * matches what the customer received.
 */
export interface ReportPdfInput {
  title: string
  period: string
  /** Extra facts under "Details" (currency, filters, who prepared it). */
  details: string[]
  sections: ReportSection[]
  notes?: string[]
}

/** Downloads any financial or operations report as a branded A4 PDF; wide tables use landscape pages. */
export async function downloadReportPDF(report: ReportPdfInput, settings: CompanySettings, today: string): Promise<void> {
  const wide = report.sections.some(section => section.headers.length > 7)
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: wide ? 'landscape' : 'portrait' })
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))
  let y = documentHeader(doc, settings, logo, 'REPORT', shortDate(today))
  y = partyColumns(doc, MARGIN, y, doc.internal.pageSize.getWidth() - MARGIN * 2, [
    { heading: 'Report', lines: [report.title, report.period] },
    { heading: 'Details', lines: report.details },
  ]) + 2
  for (const section of report.sections) {
    if (section.title) y = sectionTitle(doc, settings, y, section.title)
    const body: Cell[][] = section.rows.length
      ? section.rows
      : [[{ content: 'No records for this selection.', colSpan: section.headers.length, styles: { halign: 'center', textColor: MUTED } }]]
    y = documentTable(doc, y, section.headers.map(header => header.toUpperCase()), body, {
      rightAligned: section.rows.length ? section.numeric : undefined,
      totalRows: section.totalRows,
      fontSize: section.headers.length > 5 ? 7.8 : 8.8,
    }) + 2
  }
  for (const text of report.notes ?? []) y = note(doc, y, text)
  pageFooters(doc, settings)
  doc.save(`${reportFileName(report.title, today)}.pdf`)
}

export async function generateCombinedInvoicePDF(
  invoice: CombinedInvoice,
  customer: Customer,
  settings: CompanySettings,
  mode: 'download' | 'view' = 'view',
  /** The shipments on the invoice, for their cargo items, kg / CBM and rate. */
  shipments: Shipment[] = [],
): Promise<string> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const currency = invoice.currency
  const logo = await loadLogoBase64(companyLogoUrl(settings.logoPath))
  let y = documentHeader(doc, settings, logo, 'INVOICE', invoice.invoiceNumber, [
    shortDate(invoice.issueDate),
    invoice.status === 'CANCELLED' ? 'CANCELLED' : invoice.status === 'REPLACED' ? 'REPLACED' : '',
  ])

  y = partyColumns(doc, MARGIN, y, pageW - MARGIN * 2, [
    { heading: 'Invoiced to', lines: [
      customer.company || customer.name,
      customer.company && customer.name !== customer.company ? customer.name : '',
      customer.phone, customer.email,
      [customer.address, customer.city].map(part => part?.trim()).filter(Boolean).join(', '),
    ] },
    { heading: 'Combined invoice', lines: [
      `Date: ${shortDate(invoice.issueDate)}`,
      invoice.dueDate ? `Due: ${shortDate(invoice.dueDate)}` : '',
      customer.customerCode ? `Customer No: ${customer.customerCode}` : '',
      `${invoice.lines.length} shipment${invoice.lines.length === 1 ? '' : 's'} · ${currency}`,
    ] },
  ]) + 2

  y = sectionTitle(doc, settings, y, 'Shipments on this invoice')
  y = note(doc, y + 1.5, 'Each shipment keeps its own invoice number; this invoice brings together what is still owed on them.')
  const byId = new Map(shipments.map(shipment => [shipment.id, shipment]))
  const rows: Cell[][] = invoice.lines.map((line, index) => {
    const shipment = byId.get(line.shipmentId)
    return [
      String(index + 1),
      [line.trackingNumber, line.invoiceNumber, shortDate(line.date)].filter(Boolean).join('\n'),
      combinedCargoText(line, shipment),
      combinedMeasureText(line, shipment),
      formatAmount(line.invoiced, currency),
      formatAmount(line.paid, currency),
      formatAmount(line.balance, currency),
    ]
  })
  const totalKg = invoice.lines.reduce((sum, line) => sum + (byId.get(line.shipmentId)?.weightKg ?? line.weightKg ?? 0), 0)
  const totalCbm = invoice.lines.reduce((sum, line) => sum + (byId.get(line.shipmentId)?.volumeCbm ?? line.volumeCbm ?? 0), 0)
  const totalPcs = invoice.lines.reduce((sum, line) => sum + (byId.get(line.shipmentId)?.pcs ?? line.pieces ?? 0), 0)
  const totalIndex = rows.length
  rows.push([
    { content: 'TOTAL', colSpan: 3 },
    [`${formatQuantity(totalKg)} kg`, totalCbm > 0 ? `${formatQuantity(totalCbm)} cbm` : '', `${totalPcs} pcs`].filter(Boolean).join('\n'),
    formatAmount(invoice.totalInvoiced, currency), formatAmount(invoice.totalPaid, currency), formatAmount(invoice.totalDue, currency),
  ])
  y = documentTable(doc, y - 1,
    ['NO', 'SHIPMENT / INVOICE / DATE', 'CARGO DESCRIPTION', 'KG / CBM', 'INVOICED', 'PAID', 'BALANCE'],
    rows,
    { rightAligned: [3, 4, 5, 6], fontSize: 7.4, widths: { 0: 8, 1: 39, 3: 22, 4: 21, 5: 19, 6: 21 }, totalRows: [totalIndex] })

  y = keyValueTable(doc, y, pageW - MARGIN * 2, [
    ['AMOUNT DUE', formatAmount(invoice.totalDue, currency), 'total'],
    ...(invoice.dueDate ? [['Please pay by', shortDate(invoice.dueDate)] as [string, string]] : []),
  ])
  if (invoice.note) y = note(doc, y, invoice.note, 8.5)
  if (invoice.status === 'CANCELLED') {
    y = ensureSpace(doc, y, 14)
    stamp(doc, 'CANCELLED', BAD, pageW - MARGIN, y + 6)
    y += 14
  }

  y = paymentInformation(doc, settings, y)
  y = signatureLines(doc, y, ['Authorised signature & stamp', 'Customer signature'])
  footerNotes(doc, y, [settings.invoiceFooter, settings.termsAndConditions])
  pageFooters(doc, settings)

  if (mode === 'download') {
    doc.save(`invoice-${invoice.invoiceNumber}.pdf`)
    return ''
  }
  return blobUrl(doc)
}

function formatQuantity(value: number): string {
  return Number(value.toFixed(3)).toLocaleString('en-US')
}

/** Description, mode and route, then each cargo item, as on the single invoice. */
function combinedCargoText(line: CombinedInvoice['lines'][number], shipment: Shipment | undefined): string {
  const description = shipment?.description || line.description
  const mode = [shipment?.shipmentType || line.shipmentType, shipment ? `${shipment.origin} to ${shipment.destinationCity}` : line.route].filter(Boolean).join(' · ')
  const items = (shipment?.items ?? [])
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.itemNumber - b.itemNumber)
    .map(item => {
      const priced = item.chargeBasis === 'PER_ITEM' && item.unitPrice
        ? ` @ ${formatAmount(item.unitPrice, item.priceCurrency ?? 'USD')}`
        : ''
      return `${item.itemNumber}. ${item.description} (${item.quantity} ${item.unit})${priced}`
    })
  return [description, mode, ...items].filter(Boolean).join('\n')
}

/** Charged weight / volume, pieces and the rate billed. */
function combinedMeasureText(line: CombinedInvoice['lines'][number], shipment: Shipment | undefined): string {
  const kg = shipment?.weightKg ?? line.weightKg
  const cbm = shipment?.volumeCbm ?? line.volumeCbm
  const pcs = shipment?.pcs ?? line.pieces
  const parts = [`${formatQuantity(kg || 0)} kg`]
  if (cbm > 0) parts.push(`${formatQuantity(cbm)} cbm`)
  parts.push(`${pcs || 0} pcs`)
  if (shipment) {
    const unit = shipment.pricingUnit || (shipment.shipmentType === 'Sea Cargo' ? 'CBM' : 'KG')
    const rate = shipment.appliedRateUsd ?? shipment.baseRate
    const allPerItem = shipment.items.length > 0 && shipment.items.every(item => item.chargeBasis === 'PER_ITEM')
    if (allPerItem) parts.push('Per piece')
    else if (rate) parts.push(`USD ${rate} / ${unit}`)
  }
  return parts.join('\n')
}
