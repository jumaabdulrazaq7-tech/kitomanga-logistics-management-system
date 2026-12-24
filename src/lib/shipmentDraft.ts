import type { Currency, ShipmentItem, ShipmentItemUnit, ShipmentType } from '../types'
import { filledInvoiceCharges, parseInvoiceCharges, type InvoiceChargeLine } from './invoiceCharges.ts'

// Unfinished shipment entries ("drafts"). The Create Shipment form is saved
// as the person types, so leaving the page, closing the tab or signing out
// keeps everything entered so far. Drafts are stored in their own table
// (public.shipment_drafts): they never receive a shipment/invoice number and
// never appear in shipment lists, tracking or reports.

export const SHIPMENT_STEPS = ['Customer', 'Shipping Method', 'Cargo Items', 'Weight / CBM', 'Shipping Price', 'Currency', 'Review', 'Create'] as const
const LAST_STEP = SHIPMENT_STEPS.length - 1
const SHIPPING_METHODS: ShipmentType[] = ['Air Cargo', 'Sea Cargo']
const CURRENCIES: Currency[] = ['USD', 'TZS', 'AED']
const UNITS: ShipmentItemUnit[] = ['PCS', 'BOX', 'CARTON', 'BAG', 'SET', 'PALLET', 'UNIT', 'OTHER']

export interface ShipmentDraftForm {
  version: 1
  /** Idempotency key for create_shipment. Kept with the draft so a resumed
   *  submit can never create a second shipment for the same entry. */
  requestId: string
  step: number
  customerId: string
  customerSearch: string
  newCustomer: { name: string; phone: string; email: string }
  shippingMethod: ShipmentType
  destinationCity: string
  items: ShipmentItem[]
  weightKg: string
  totalCbm: string
  dimensions: { length: string; width: string; height: string; packages: string }
  overrideEnabled: boolean
  overrideRate: string
  overrideReason: string
  invoiceCurrency: Currency
  notes: string
  /** Date the cargo was received (YYYY-MM-DD); empty means today. */
  shipmentDate?: string
  /** Other charges to bill on the invoice. */
  charges?: InvoiceChargeLine[]
}

export interface ShipmentDraft {
  id: string
  step: number
  customerLabel: string
  shippingMethod: string
  form: ShipmentDraftForm
  createdAt: string
  updatedAt: string
}

export function emptyDraftItem(number: number): ShipmentItem {
  return { itemNumber: number, description: '', quantity: 1, unit: 'PCS', sortOrder: number - 1 }
}

export function emptyDraftForm(requestId: string): ShipmentDraftForm {
  return {
    version: 1,
    requestId,
    step: 0,
    customerId: '',
    customerSearch: '',
    newCustomer: { name: '', phone: '', email: '' },
    shippingMethod: 'Air Cargo',
    destinationCity: 'Dar es Salaam',
    items: [emptyDraftItem(1)],
    weightKg: '',
    totalCbm: '',
    dimensions: { length: '', width: '', height: '', packages: '1' },
    overrideEnabled: false,
    overrideRate: '',
    overrideReason: '',
    invoiceCurrency: 'USD',
    notes: '',
  }
}

/** True once the person has typed or chosen anything worth keeping. An
 *  untouched form never becomes a draft. */
export function hasDraftContent(form: ShipmentDraftForm): boolean {
  const empty = emptyDraftForm(form.requestId)
  return Boolean(
    form.customerId ||
    form.customerSearch.trim() ||
    form.newCustomer.name.trim() || form.newCustomer.phone.trim() || form.newCustomer.email.trim() ||
    form.items.some(item => item.description.trim()) ||
    form.items.length > 1 ||
    form.weightKg.trim() || form.totalCbm.trim() ||
    form.overrideRate.trim() || form.overrideReason.trim() ||
    form.notes.trim() ||
    Boolean(form.shipmentDate) ||
    filledInvoiceCharges(form.charges ?? []).length > 0 ||
    form.step > 0 ||
    form.shippingMethod !== empty.shippingMethod ||
    form.destinationCity !== empty.destinationCity ||
    form.invoiceCurrency !== empty.invoiceCurrency
  )
}

/** Short customer name shown on the drafts list. */
export function draftCustomerLabel(form: ShipmentDraftForm, selectedCustomerName?: string): string {
  return (selectedCustomerName || form.newCustomer.name || form.customerSearch).trim().slice(0, 200)
}

export function draftStepLabel(step: number): string {
  const index = clampStep(step)
  return `Step ${index + 1} of ${SHIPMENT_STEPS.length} · ${SHIPMENT_STEPS[index]}`
}

function clampStep(step: unknown): number {
  const value = Math.trunc(Number(step))
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), LAST_STEP) : 0
}

const text = (value: unknown, fallback = ''): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** Reads a stored draft defensively: anything missing or malformed falls back
 *  to the empty form's value, so an old or damaged draft still opens. The
 *  Create step itself is never restored — the person reviews before saving. */
export function parseDraftForm(raw: unknown, fallbackRequestId: string): ShipmentDraftForm {
  const data = record(raw)
  const base = emptyDraftForm(text(data.requestId) || fallbackRequestId)
  const customer = record(data.newCustomer)
  const dims = record(data.dimensions)
  const charges = parseInvoiceCharges(data.charges)
  const items = Array.isArray(data.items)
    ? data.items.map(record).map((item, index) => ({
      itemNumber: index + 1,
      description: text(item.description),
      quantity: Number.isFinite(Number(item.quantity)) ? Number(item.quantity) : 1,
      unit: UNITS.includes(item.unit as ShipmentItemUnit) ? item.unit as ShipmentItemUnit : 'PCS',
      sortOrder: index,
      ...(item.chargeBasis === 'PER_ITEM'
        ? {
          chargeBasis: 'PER_ITEM' as const,
          unitPrice: Number.isFinite(Number(item.unitPrice ?? item.unitPriceUsd)) ? Number(item.unitPrice ?? item.unitPriceUsd) : 0,
          priceCurrency: (['USD', 'TZS', 'AED'] as const).find(code => code === item.priceCurrency) ?? 'USD' as const,
        }
        : {}),
    }))
    : base.items
  return {
    ...base,
    step: Math.min(clampStep(data.step), LAST_STEP - 1),
    customerId: text(data.customerId),
    customerSearch: text(data.customerSearch),
    newCustomer: { name: text(customer.name), phone: text(customer.phone), email: text(customer.email) },
    shippingMethod: SHIPPING_METHODS.includes(data.shippingMethod as ShipmentType) ? data.shippingMethod as ShipmentType : base.shippingMethod,
    destinationCity: text(data.destinationCity, base.destinationCity) || base.destinationCity,
    items: items.length ? items : base.items,
    weightKg: text(data.weightKg),
    totalCbm: text(data.totalCbm),
    dimensions: {
      length: text(dims.length), width: text(dims.width), height: text(dims.height),
      packages: text(dims.packages, base.dimensions.packages) || base.dimensions.packages,
    },
    overrideEnabled: data.overrideEnabled === true,
    overrideRate: text(data.overrideRate),
    overrideReason: text(data.overrideReason),
    invoiceCurrency: CURRENCIES.includes(data.invoiceCurrency as Currency) ? data.invoiceCurrency as Currency : base.invoiceCurrency,
    notes: text(data.notes),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(text(data.shipmentDate)) ? { shipmentDate: text(data.shipmentDate) } : {}),
    ...(charges.length ? { charges } : {}),
  }
}

// --- local safety copy --------------------------------------------------------
// Every change is also written to localStorage straight away (synchronously),
// so closing the tab or losing the connection before the server save finishes
// still keeps the work. The copy is uploaded and removed on the next sync.

export type PendingDrafts = Record<string, ShipmentDraft>

export function pendingDraftsKey(prefix: string, userId: string): string {
  return `${prefix}-shipment-drafts-pending:${userId}`
}

export function readPendingDrafts(storage: Pick<Storage, 'getItem'> | undefined, key: string): PendingDrafts {
  try {
    const parsed = JSON.parse(storage?.getItem(key) || '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as PendingDrafts : {}
  } catch {
    return {}
  }
}

export function writePendingDrafts(storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined, key: string, drafts: PendingDrafts): void {
  try {
    if (Object.keys(drafts).length === 0) storage?.removeItem(key)
    else storage?.setItem(key, JSON.stringify(drafts))
  } catch {
    // Storage full or blocked (private mode): the server save still runs.
  }
}

/** Server drafts merged with any newer local copies, newest first. */
export function mergeDrafts(server: ShipmentDraft[], pending: PendingDrafts): ShipmentDraft[] {
  const byId = new Map(server.map(draft => [draft.id, draft]))
  for (const draft of Object.values(pending)) {
    const existing = byId.get(draft.id)
    if (!existing || time(draft.updatedAt) > time(existing.updatedAt)) byId.set(draft.id, draft)
  }
  return [...byId.values()].sort((a, b) => time(b.updatedAt) - time(a.updatedAt))
}

function time(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}
