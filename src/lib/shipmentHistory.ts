import type { StatusEvent, StatusEventType } from '../types/index.ts'
import { shipmentStatusLabel } from '../types/index.ts'

// Builds the "Change History" shown on a shipment: who changed what and when.
// Status changes come from shipment_status_history; edits come from
// shipment_invoice_corrections (before_snapshot vs result.shipment).

export interface FieldChange { field: string; before: string; after: string }

export interface HistoryEntry {
  kind: 'status' | 'edit'
  at: string
  by: string
  title: string
  reason?: string
  changes: FieldChange[]
}

export interface CorrectionRow {
  revision: number
  reason: string
  actor_name: string
  created_at: string
  before_snapshot: Record<string, unknown> | null
  result: { shipment?: Record<string, unknown> } | null
}

const SHIPMENT_FIELDS: [string, string][] = [
  ['created_at', 'Shipment date'],
  ['customer_name_snapshot', 'Customer name'],
  ['customer_phone_snapshot', 'Customer phone'],
  ['customer_email_snapshot', 'Customer email'],
  ['origin', 'Origin'],
  ['destination', 'Destination'],
  ['destination_city', 'Destination city'],
  ['description', 'Cargo description'],
  ['notes', 'Notes'],
  ['weight_kg', 'Weight (KG)'],
  ['volume_cbm', 'Volume (CBM)'],
  ['applied_rate_usd', 'Rate (USD)'],
  ['other_charges', 'Other charges'],
  ['discount', 'Discount'],
  ['discount_reason', 'Discount reason'],
  ['invoice_currency', 'Invoice currency'],
  ['selected_exchange_rate', 'Exchange rate'],
  ['invoice_amount', 'Invoice total'],
]

function show(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return String(Number(value))
  return String(value)
}

function same(a: unknown, b: unknown): boolean {
  return show(a) === show(b)
}

type ItemRow = { id?: unknown; description?: unknown; unit_price?: unknown; unit_price_usd?: unknown; price_currency?: unknown; sort_order?: unknown }

export function correctionChanges(before: Record<string, unknown> | null, after: Record<string, unknown> | null | undefined): FieldChange[] {
  if (!before || !after) return []
  const changes: FieldChange[] = []
  for (const [key, label] of SHIPMENT_FIELDS) {
    if (!same(before[key], after[key])) changes.push({ field: label, before: show(before[key]), after: show(after[key]) })
  }
  const beforeItems = (Array.isArray(before.shipment_items) ? before.shipment_items : []) as ItemRow[]
  const afterItems = (Array.isArray(after.shipment_items) ? after.shipment_items : []) as ItemRow[]
  beforeItems.forEach((item, index) => {
    const next = afterItems.find(candidate => candidate.id === item.id)
    if (!next) return
    const label = `Item ${index + 1}`
    if (!same(item.description, next.description)) {
      changes.push({ field: `${label} description`, before: show(item.description), after: show(next.description) })
    }
    const beforePrice = item.unit_price ?? item.unit_price_usd
    const afterPrice = next.unit_price ?? next.unit_price_usd
    if (!same(beforePrice, afterPrice)) {
      const currency = show(next.price_currency ?? 'USD')
      changes.push({ field: `${label} price per piece`, before: `${currency} ${show(beforePrice)}`, after: `${currency} ${show(afterPrice)}` })
    }
  })
  return changes
}

// Hold and cancel events are kept in the same timeline as status changes.
const FLAG_TITLES: Partial<Record<StatusEventType, string>> = {
  HOLD_APPLIED: 'Put on hold',
  HOLD_RELEASED: 'Hold released',
  CANCELLED: 'Shipment cancelled',
  RESTORED: 'Shipment restored',
}

export function buildShipmentHistory(statusHistory: readonly StatusEvent[], corrections: readonly CorrectionRow[]): HistoryEntry[] {
  const entries: HistoryEntry[] = []
  for (const event of statusHistory) {
    const flag = event.eventType && event.eventType !== 'STATUS' ? FLAG_TITLES[event.eventType] : undefined
    entries.push({
      kind: 'status',
      at: event.timestamp,
      by: event.staff || 'Unknown',
      title: flag ?? (event.previousStatus
        ? `Status: ${shipmentStatusLabel(event.previousStatus)} → ${shipmentStatusLabel(event.status)}`
        : `Status: ${shipmentStatusLabel(event.status)}`),
      reason: flag ? (event.internalNote || event.note) : event.isCorrection ? event.correctionReason : undefined,
      changes: [],
    })
  }
  for (const row of corrections) {
    const changes = correctionChanges(row.before_snapshot, row.result?.shipment)
    const dateOnly = changes.length > 0 && changes.every(change => change.field === 'Shipment date')
    entries.push({
      kind: 'edit',
      at: row.created_at,
      by: row.actor_name || 'Unknown',
      title: dateOnly ? 'Shipment date changed' : `Shipment edited (invoice revision ${row.revision})`,
      reason: row.reason,
      changes,
    })
  }
  return entries.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
}
