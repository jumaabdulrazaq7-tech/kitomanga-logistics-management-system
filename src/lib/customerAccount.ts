import type { CargoExtraCharge, Currency, PaymentRecord, Shipment } from '../types'
import { shipmentFinancialSummary, type ShipmentFinancialSummary } from './accounting.ts'

export interface CurrencyTotals {
  invoiced: number
  paid: number
  /** Unpaid amount still owed (shipments with a positive balance only). */
  outstanding: number
  /** Amount paid beyond what was due (overpayments), shown as a credit. */
  credit: number
}

export interface CustomerShipmentRow {
  shipment: Shipment
  currency: Currency
  financial: ShipmentFinancialSummary
  voided: boolean
}

export interface CustomerAccountSummary {
  rows: CustomerShipmentRow[]
  shipmentCount: number
  voidedCount: number
  activeCount: number
  deliveredCount: number
  unpaidShipmentCount: number
  byCurrency: Partial<Record<Currency, CurrencyTotals>>
  totalWeightKg: number
  totalVolumeCbm: number
  totalPieces: number
  firstShipmentAt?: string
  lastShipmentAt?: string
  lastPaymentAt?: string
}

const round = (value: number) => Math.round(value * 100) / 100

/**
 * Everything the customer profile shows about money and cargo for one
 * customer, from the shipments, payments and extra charges already loaded.
 * Voided shipments are listed but left out of every total.
 */
export function customerAccountSummary(
  customerId: string,
  shipments: Shipment[],
  payments: PaymentRecord[],
  extraCharges: CargoExtraCharge[],
): CustomerAccountSummary {
  const own = shipments
    .filter(shipment => shipment.customerId === customerId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const rows: CustomerShipmentRow[] = own.map(shipment => ({
    shipment,
    currency: shipment.invoiceCurrency ?? shipment.currency,
    voided: Boolean(shipment.voidedAt),
    financial: shipmentFinancialSummary(
      shipment.invoiceAmount ?? shipment.totalAmount,
      shipment.amountPaid,
      extraCharges.filter(charge => charge.shipmentId === shipment.id && charge.status === 'ACTIVE'),
    ),
  }))

  const byCurrency: Partial<Record<Currency, CurrencyTotals>> = {}
  let totalWeightKg = 0
  let totalVolumeCbm = 0
  let totalPieces = 0
  let deliveredCount = 0
  let unpaidShipmentCount = 0

  for (const row of rows) {
    if (row.voided) continue
    const totals = byCurrency[row.currency] ?? (byCurrency[row.currency] = { invoiced: 0, paid: 0, outstanding: 0, credit: 0 })
    totals.invoiced = round(totals.invoiced + row.financial.totalDue)
    totals.paid = round(totals.paid + row.financial.amountPaid)
    if (row.financial.balance > 0.005) {
      totals.outstanding = round(totals.outstanding + row.financial.balance)
      unpaidShipmentCount += 1
    } else if (row.financial.balance < -0.005) {
      totals.credit = round(totals.credit - row.financial.balance)
    }
    totalWeightKg += row.shipment.weightKg || 0
    totalVolumeCbm += row.shipment.volumeCbm || 0
    totalPieces += row.shipment.pcs || 0
    if (row.shipment.status === 'DELIVERED') deliveredCount += 1
  }

  const shipmentIds = new Set(own.map(shipment => shipment.id))
  const lastPaymentAt = payments
    .filter(payment => isCustomerPayment(payment, shipmentIds) && isCountedPayment(payment))
    .map(payment => payment.date)
    .sort()
    .at(-1)

  const counted = rows.filter(row => !row.voided)
  return {
    rows,
    shipmentCount: rows.length,
    voidedCount: rows.length - counted.length,
    activeCount: counted.length - deliveredCount,
    deliveredCount,
    unpaidShipmentCount,
    byCurrency,
    totalWeightKg: round(totalWeightKg),
    totalVolumeCbm: Math.round(totalVolumeCbm * 1000) / 1000,
    totalPieces,
    firstShipmentAt: counted.at(-1)?.shipment.createdAt,
    lastShipmentAt: counted[0]?.shipment.createdAt,
    lastPaymentAt,
  }
}

/** A payment belongs to the customer through its shipment, even after that shipment was deleted. */
export function isCustomerPayment(payment: PaymentRecord, shipmentIds: Set<string>): boolean {
  const id = payment.shipmentId ?? payment.shipmentIdSnapshot
  return Boolean(id && shipmentIds.has(id))
}

/** Voided and refunded payments are listed but not counted as money received. */
export function isCountedPayment(payment: PaymentRecord): boolean {
  return payment.status === undefined || payment.status === 'POSTED' || payment.status === 'DRAFT'
}

/**
 * How one payment is split over unpaid invoices, oldest first (the same rule
 * record_customer_payment() uses on the server). Returns the amount for each
 * balance, in the order given; amounts are in cents-precision.
 */
export function allocateOldestFirst(balances: number[], amount: number): number[] {
  let remaining = Math.max(0, Math.round(amount * 100))
  return balances.map(balance => {
    const due = Math.max(0, Math.round(balance * 100))
    const part = Math.min(due, remaining)
    remaining -= part
    return part / 100
  })
}
