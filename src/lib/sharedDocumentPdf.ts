// Draws the PDF of a shared document from the facts kept with its link
// (create_live_document_share()), with the same code staff documents use.
import { generateCombinedInvoicePDF, generateConsolidatedStatementPDF, generateInvoicePDF, printAdvanceReceipt, printPaymentReceipt, printShipmentReceipt } from './pdf'
import { ledgerEntriesByCustomer } from './customerLedger'
import { mapCargoExtraCharge, mapCombinedInvoice, mapCustomer, mapPayment, mapSettings, mapShipment } from './rowMappers'

export interface SharedPayload {
  kind: 'INVOICE' | 'GRN' | 'RECEIPT' | 'COMBINED_INVOICE' | 'STATEMENT'
  id: string
  from: string | null
  to: string | null
  today: string
  settings: Record<string, unknown>
  customer: Record<string, unknown> | null
  shipments: Array<Record<string, unknown>>
  payments: Array<Record<string, unknown>>
  charges: Array<Record<string, unknown>>
  combined: Record<string, unknown> | null
}

export async function sharedDocumentPdf(payload: SharedPayload): Promise<string> {
  const settings = mapSettings(payload.settings)
  const customer = payload.customer ? mapCustomer(payload.customer) : undefined
  const shipments = payload.shipments.map(mapShipment)
  const payments = payload.payments.map(mapPayment)
  const charges = payload.charges.map(mapCargoExtraCharge)
  const [shipment] = shipments
  if (payload.kind === 'INVOICE' && shipment) return generateInvoicePDF(shipment, customer, payments, settings, charges, 'view')
  if (payload.kind === 'GRN' && shipment) return printShipmentReceipt(shipment, customer, payments, settings, charges, 'view')
  if (payload.kind === 'RECEIPT') {
    const payment = payments.find(row => row.id === payload.id)
    if (payment?.kind === 'ADVANCE' && customer) return printAdvanceReceipt(payment, customer, settings, 'view')
    if (payment && shipment) return printPaymentReceipt(payment, shipment, customer, settings, payments, charges, 'view')
  }
  if (payload.kind === 'COMBINED_INVOICE' && payload.combined && customer) return generateCombinedInvoicePDF(mapCombinedInvoice(payload.combined), customer, settings, 'view', shipments)
  if (payload.kind === 'STATEMENT' && customer) {
    const entries = ledgerEntriesByCustomer(shipments, payments, charges).get(customer.id) ?? []
    return generateConsolidatedStatementPDF(customer, entries, { from: payload.from ?? '', to: payload.to ?? '' }, settings, payload.today)
  }
  throw new Error('This document could not be opened.')
}
