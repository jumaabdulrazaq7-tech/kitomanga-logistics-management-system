// Direct label printing from the KITOMANGA Windows app: labels are drawn at
// the printer's resolution and sent to the chosen thermal printer as a RAW
// job (no print dialog). In a normal browser, or before a printer is chosen
// on this PC, printing falls back to the print dialog.
import toast from 'react-hot-toast'
import type { CompanySettings, Customer, Shipment } from '../types'
import { buildFeedJob, buildLabelJob, type LabelJobOptions, type MonoBitmap } from './escpos'
import { printItemStickers, type StickerEntry } from './itemStickers'
import { itemStickerBitmap, shippingLabelBitmap, type LabelRoll } from './labelRaster'
import { printShippingLabel } from './pdf'

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

const PRINTER_KEY = 'kml.directLabelPrinter'
const ALIGNMENT_KEY = 'kml.directLabelAlignment'

/** How labels line up on this PC's printer (each printer and roll differs). */
export interface LabelAlignment { gapSensor: boolean }

const DEFAULT_ALIGNMENT: LabelAlignment = { gapSensor: false }

export function getLabelAlignment(): LabelAlignment {
  try {
    const saved = JSON.parse(localStorage.getItem(ALIGNMENT_KEY) ?? '{}') as Partial<LabelAlignment>
    return { gapSensor: saved.gapSensor === true }
  } catch {
    return { ...DEFAULT_ALIGNMENT }
  }
}

export function setLabelAlignment(alignment: LabelAlignment) {
  try { localStorage.setItem(ALIGNMENT_KEY, JSON.stringify(alignment)) } catch { /* not remembered */ }
}

function tauriInvoke(): Invoke | null {
  const w = window as unknown as {
    __TAURI__?: { core?: { invoke?: Invoke } }
    __TAURI_INTERNALS__?: { invoke?: Invoke }
  }
  return w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke ?? null
}

/** True inside the Windows app version that can print without a dialog. */
export function canPrintDirect(): boolean {
  return tauriInvoke() !== null
}

/** The label printer chosen on this PC (each computer has its own printer). */
export function getDirectPrinter(): string | null {
  try { return localStorage.getItem(PRINTER_KEY) || null } catch { return null }
}

export function setDirectPrinter(name: string | null) {
  try {
    if (name) localStorage.setItem(PRINTER_KEY, name)
    else localStorage.removeItem(PRINTER_KEY)
  } catch {
    // Storage unavailable: the choice simply is not remembered.
  }
}

export async function listPrinters(): Promise<string[]> {
  const invoke = tauriInvoke()
  if (!invoke) return []
  return (await invoke('list_printers')) as string[]
}

function rollOf(settings: CompanySettings): LabelRoll {
  return { width: settings.labelWidthMm, height: settings.labelHeightMm, gap: settings.labelGapMm }
}

async function sendBytes(printer: string, job: Uint8Array, jobName: string) {
  const invoke = tauriInvoke()
  if (!invoke) throw new Error('Direct printing needs the KITOMANGA Windows app.')
  await invoke('print_raw', { printer, data: Array.from(job), jobName })
}

async function send(printer: string, labels: MonoBitmap[], gapMm: number, jobName: string, alignment: LabelJobOptions = getLabelAlignment()) {
  await sendBytes(printer, buildLabelJob(labels, gapMm, alignment), jobName)
}

/** Moves the paper forward so a label's top can be lined up with the print head. */
export async function feedPaper(printer: string, mm: number): Promise<void> {
  await sendBytes(printer, buildFeedJob(mm), 'KITOMANGA paper feed')
}

/**
 * One-off correction after a print started `startedLowMm` below the top of
 * its label: feeds the rest of that label and its gap, so the print head sits
 * at the top of the next label. Labels after that stay aligned, because every
 * print ends exactly one label further on.
 */
export function realignFeedMm(startedLowMm: number, settings: CompanySettings): number {
  const pitch = settings.labelHeightMm + settings.labelGapMm
  const low = ((startedLowMm % pitch) + pitch) % pitch
  return low === 0 ? 0 : pitch - low
}

function directTarget(): string | null {
  return canPrintDirect() ? getDirectPrinter() : null
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Prints item stickers: straight to the label printer in the Windows app, otherwise through the print dialog. */
export async function printStickers(entries: StickerEntry[], settings: CompanySettings): Promise<boolean> {
  const printer = directTarget()
  if (!printer) return printItemStickers(entries, settings)
  try {
    const roll = rollOf(settings)
    const labels: MonoBitmap[] = []
    for (const entry of entries) {
      const { bitmap } = await itemStickerBitmap(entry, roll, settings)
      for (let copy = 0; copy < Math.max(1, entry.copies ?? 1); copy++) labels.push(bitmap)
    }
    await send(printer, labels, roll.gap, 'KITOMANGA item stickers')
    return true
  } catch (error) {
    toast.error(`Could not print to ${printer}: ${errorText(error)}`)
    return false
  }
}

/** Prints the shipping label: straight to the label printer in the Windows app, otherwise as a PDF. */
export async function printShippingLabelAuto(shipment: Shipment, customer: Customer | undefined, settings: CompanySettings): Promise<'direct' | 'pdf' | 'failed'> {
  const printer = directTarget()
  if (!printer) {
    await printShippingLabel(shipment, customer, settings)
    return 'pdf'
  }
  try {
    const roll = rollOf(settings)
    const { bitmap } = await shippingLabelBitmap(shipment, customer, roll, settings)
    await send(printer, [bitmap], roll.gap, `KITOMANGA label ${shipment.trackingNumber}`)
    return 'direct'
  } catch (error) {
    toast.error(`Could not print to ${printer}: ${errorText(error)}`)
    return 'failed'
  }
}

/** Prints one sample sticker so staff can check size and alignment. */
export async function printTestLabel(printer: string, settings: CompanySettings, alignment: LabelAlignment = getLabelAlignment()): Promise<void> {
  const roll = rollOf(settings)
  const now = new Date()
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
  const shipment = {
    trackingNumber: `TEST-${stamp}`,
    shipmentType: 'Test print',
    customerNameSnapshot: 'Label test',
  } as unknown as Shipment
  const entry: StickerEntry = {
    item: { itemCode: `TEST-${stamp}-01`, itemNumber: 1, description: `${roll.width} x ${roll.height}mm, gap ${roll.gap}mm`, quantity: 1, unit: 'pcs' } as unknown as StickerEntry['item'],
    shipment,
    customer: undefined,
    copies: 1,
  }
  const { bitmap } = await itemStickerBitmap(entry, roll, settings)
  await send(printer, [bitmap], roll.gap, 'KITOMANGA test label', alignment)
}
