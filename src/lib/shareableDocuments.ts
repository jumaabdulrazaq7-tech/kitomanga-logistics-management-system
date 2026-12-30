import type { StatementShipmentRow } from './pdf'
import type { CargoExtraCharge, CombinedInvoice, CompanySettings, Customer, PackingAllocation, PackingBox, PackingList, PaymentRecord, Shipment } from '../types'
import { pdfForUrl, releasePdfUrl, generateCombinedInvoicePDF, generateConsolidatedStatementPDF, generateCustomerStatementPDF, generateInvoicePDF, printAdvanceReceipt, printPackingList, printPaymentReceipt, printShipmentReceipt, printShippingLabel } from './pdf'
import { blobFromObjectUrl } from './documentShare'
import type { ShareableDocument } from './documentShare'
import { SHARE_DOCUMENT_LABELS, shareFileName } from './documentShareText'
import type { ShareDocumentType } from './documentShareText'
import type { LedgerEntry } from './customerLedger'

async function fromViewUrl(make: () => Promise<string>): Promise<Blob> {
  const url = await make()
  try {
    const known = pdfForUrl(url)
    return known ?? await blobFromObjectUrl(url)
  } finally {
    releasePdfUrl(url)
  }
}

function base(type: ShareDocumentType, number: string, customer: Customer | undefined, shipment?: Shipment) {
  return {
    type,
    number,
    title: `${SHARE_DOCUMENT_LABELS[type]} — ${number}`,
    fileName: shareFileName(type, number),
    customerId: customer?.id,
    trackingNumber: shipment?.trackingNumber,
    recipientName: customer?.name || shipment?.customerNameSnapshot || undefined,
    recipientEmail: customer?.email || shipment?.customerEmailSnapshot || undefined,
    recipientPhone: customer?.phone || shipment?.customerPhoneSnapshot || undefined,
  }
}

export function invoiceDocument(shipment: Shipment, customer: Customer | undefined, payments: PaymentRecord[], settings: CompanySettings, charges: CargoExtraCharge[]): ShareableDocument {
  const number = shipment.invoiceNumber || shipment.trackingNumber
  return { key: `inv-${shipment.id}`, ...base('INVOICE', number, customer, shipment), shipmentId: shipment.id,
    build: () => fromViewUrl(() => generateInvoicePDF(shipment, customer, payments, settings, charges, 'view')) }
}

/** A combined invoice is shared as an invoice (same document type for links and email). */
export function combinedInvoiceDocument(invoice: CombinedInvoice, customer: Customer, settings: CompanySettings, shipments: Shipment[] = []): ShareableDocument {
  const onInvoice = shipments.filter(shipment => invoice.shipmentIds.includes(shipment.id))
  return { key: `cinv-${invoice.id}`, ...base('INVOICE', invoice.invoiceNumber, customer), title: `Combined Invoice — ${invoice.invoiceNumber}`,
    build: () => fromViewUrl(() => generateCombinedInvoicePDF(invoice, customer, settings, 'view', onInvoice)) }
}

export function grnDocument(shipment: Shipment, customer: Customer | undefined, payments: PaymentRecord[], settings: CompanySettings, charges: CargoExtraCharge[]): ShareableDocument {
  return { key: `grn-${shipment.id}`, ...base('GRN', shipment.trackingNumber, customer, shipment), shipmentId: shipment.id,
    build: () => fromViewUrl(() => printShipmentReceipt(shipment, customer, payments, settings, charges, 'view')) }
}

export function labelDocument(shipment: Shipment, customer: Customer | undefined, settings: CompanySettings): ShareableDocument {
  return { key: `lbl-${shipment.id}`, ...base('SHIPPING_LABEL', shipment.trackingNumber, customer, shipment), shipmentId: shipment.id,
    build: () => fromViewUrl(() => printShippingLabel(shipment, customer, settings, 'view')) }
}

export function paymentReceiptDocument(payment: PaymentRecord, shipment: Shipment, customer: Customer | undefined, settings: CompanySettings, payments: PaymentRecord[], charges: CargoExtraCharge[]): ShareableDocument {
  return { key: `rct-${payment.id}`, ...base('PAYMENT_RECEIPT', payment.receiptNumber, customer, shipment), shipmentId: shipment.id, paymentId: payment.id,
    build: () => fromViewUrl(() => printPaymentReceipt(payment, shipment, customer, settings, payments, charges, 'view')) }
}

export function advanceReceiptDocument(payment: PaymentRecord, customer: Customer, settings: CompanySettings): ShareableDocument {
  return { key: `rct-${payment.id}`, ...base('PAYMENT_RECEIPT', payment.receiptNumber, customer), paymentId: payment.id,
    build: () => fromViewUrl(() => printAdvanceReceipt(payment, customer, settings, 'view')) }
}

export function packingListDocument(list: PackingList, shipments: Shipment[], boxes: PackingBox[], allocations: PackingAllocation[], customers: Customer[], settings: CompanySettings): ShareableDocument {
  return { key: `pl-${list.id}`, ...base('PACKING_LIST', list.listId, undefined), packingListId: list.id, recipientName: undefined,
    build: () => fromViewUrl(() => printPackingList(list, shipments, boxes, allocations, customers, settings, 'view')) }
}

export function statementDocument(customer: Customer, rows: StatementShipmentRow[], payments: PaymentRecord[], settings: CompanySettings, today: string): ShareableDocument {
  const number = customer.customerCode || customer.name
  return { key: `stm-${customer.id}`, ...base('STATEMENT', number, customer), title: `Customer Statement — ${number} (${today})`, fileName: shareFileName('STATEMENT', `${number}-${today}`),
    build: () => fromViewUrl(() => generateCustomerStatementPDF(customer, rows, payments, settings, today, 'view')) }
}

/** One statement of everything billed and paid in a period, with the balances before and after it. */
export function consolidatedStatementDocument(customer: Customer, entries: LedgerEntry[], period: { from: string; to: string }, settings: CompanySettings, today: string): ShareableDocument {
  const number = customer.customerCode || customer.name
  const from = period.from || entries[0]?.date || today
  const to = period.to || today
  return { key: `cstm-${customer.id}-${from}-${to}`, ...base('STATEMENT', number, customer), title: `Consolidated Statement — ${number} (${from} to ${to})`, fileName: shareFileName('STATEMENT', `${number}-${from}-to-${to}`),
    build: () => fromViewUrl(() => generateConsolidatedStatementPDF(customer, entries, period, settings, today)) }
}

/** Every document for one shipment: invoice, goods received note, label and each payment receipt. */
export function shipmentDocuments(input: {
  shipment: Shipment
  customer: Customer | undefined
  payments: PaymentRecord[]
  settings: CompanySettings
  charges: CargoExtraCharge[]
}): ShareableDocument[] {
  const { shipment, customer, payments, settings, charges } = input
  return [
    invoiceDocument(shipment, customer, payments, settings, charges),
    grnDocument(shipment, customer, payments, settings, charges),
    labelDocument(shipment, customer, settings),
    ...payments.map(payment => paymentReceiptDocument(payment, shipment, customer, settings, payments, charges)),
  ]
}
