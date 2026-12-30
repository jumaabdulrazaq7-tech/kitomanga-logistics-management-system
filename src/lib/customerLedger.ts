// The customer ledger: every invoice, extra charge and payment of a customer in
// date order with a running balance, kept separately for each currency. The
// ledger screen, the consolidated statement PDF, the Excel (CSV) download and
// the Customer Statement report are all made from it.
import type { CargoExtraCharge, Currency, Customer, PaymentRecord, Shipment } from '../types'
import { CARGO_EXTRA_CHARGE_LABELS, formatAmount } from '../types/index.ts'
import type { ReportSection } from './reportSection.ts'

export type LedgerEntryKind = 'INVOICE' | 'CHARGE' | 'PAYMENT'

export interface LedgerEntry {
  kind: LedgerEntryKind
  date: string
  /** Invoice or receipt number. */
  reference: string
  /** Empty for an advance, which belongs to no shipment. */
  shipmentId: string
  trackingNumber: string
  description: string
  currency: Currency
  /** Amount billed to the customer, or advance money used up. */
  debit: number
  /** Amount the customer paid. */
  credit: number
}

export interface CurrencyLedger {
  currency: Currency
  /** Balance brought forward from before the period (negative = customer in credit). */
  opening: number
  entries: Array<LedgerEntry & { balance: number }>
  invoiced: number
  charges: number
  paid: number
  closing: number
}

/** An invoice with something still owed on the last day of the period. */
export interface OpenInvoice {
  shipmentId: string
  trackingNumber: string
  invoiceNumber: string
  date: string
  currency: Currency
  billed: number
  paid: number
  balance: number
}

export interface DateRange { from?: string; to?: string }

const CURRENCY_ORDER: Currency[] = ['USD', 'TZS', 'AED']
const KIND_ORDER: Record<LedgerEntryKind, number> = { INVOICE: 0, CHARGE: 1, PAYMENT: 2 }
const money = (value: number) => Math.round(value * 100) / 100
const total = <T>(rows: T[], pick: (row: T) => number) => money(rows.reduce((sum, row) => sum + pick(row), 0))

/**
 * Every customer's entries, oldest first. Voided shipments (and payments on
 * them), charges the company bears itself, and refunded or voided payments are
 * left out, so the last balance is what the customer owes on their profile.
 */
export function ledgerEntriesByCustomer(shipments: Shipment[], payments: PaymentRecord[], extraCharges: CargoExtraCharge[]): Map<string, LedgerEntry[]> {
  const byCustomer = new Map<string, LedgerEntry[]>()
  const live = new Map(shipments.filter(shipment => !shipment.voidedAt).map(shipment => [shipment.id, shipment]))
  const add = (shipment: Pick<Shipment, 'id' | 'customerId' | 'trackingNumber'>, entry: Pick<LedgerEntry, 'kind' | 'date' | 'reference' | 'description' | 'currency' | 'debit' | 'credit'>) => {
    const own = byCustomer.get(shipment.customerId) ?? []
    if (!own.length) byCustomer.set(shipment.customerId, own)
    own.push({ ...entry, date: entry.date.slice(0, 10), shipmentId: shipment.id, trackingNumber: shipment.trackingNumber })
  }
  for (const shipment of live.values()) {
    add(shipment, {
      kind: 'INVOICE', date: shipment.createdAt, reference: shipment.invoiceNumber || shipment.trackingNumber, description: 'Shipping invoice',
      currency: shipment.invoiceCurrency ?? shipment.currency, debit: money(shipment.invoiceAmount ?? shipment.totalAmount), credit: 0,
    })
  }
  for (const charge of extraCharges) {
    const shipment = live.get(charge.shipmentId)
    if (!shipment || charge.status !== 'ACTIVE' || charge.direction !== 'billable_to_customer') continue
    add(shipment, {
      kind: 'CHARGE', date: charge.chargeDate, reference: shipment.invoiceNumber || shipment.trackingNumber,
      description: charge.customLabel || CARGO_EXTRA_CHARGE_LABELS[charge.chargeType], currency: charge.currency, debit: money(charge.amount), credit: 0,
    })
  }
  for (const payment of payments) {
    const shipment = payment.shipmentId ? live.get(payment.shipmentId) : undefined
    if (payment.status && payment.status !== 'POSTED') continue
    // An advance is credit the customer has before any invoice needs it.
    if (payment.kind === 'ADVANCE' && payment.customerId) {
      add({ id: '', customerId: payment.customerId, trackingNumber: '' }, {
        kind: 'PAYMENT', date: payment.date, reference: payment.receiptNumber, description: `Advance received (${payment.method})`,
        currency: payment.currency, debit: 0, credit: money(payment.amount),
      })
      continue
    }
    if (!shipment) continue
    if (payment.kind === 'FROM_ADVANCE') {
      add({ id: '', customerId: shipment.customerId, trackingNumber: '' }, {
        kind: 'PAYMENT', date: payment.date, reference: payment.receiptNumber, description: `Advance used on ${shipment.invoiceNumber || shipment.trackingNumber}`,
        currency: payment.receivedCurrency ?? payment.currency, debit: money(payment.receivedAmount ?? payment.amount), credit: 0,
      })
    }
    add(shipment, {
      kind: 'PAYMENT', date: payment.date, reference: payment.receiptNumber, description: payment.kind === 'FROM_ADVANCE' ? 'Paid from advance' : `Payment received (${payment.method})`,
      currency: payment.currency, debit: 0, credit: money(payment.amount),
    })
  }
  for (const entries of byCustomer.values()) {
    entries.sort((a, b) => a.date.localeCompare(b.date) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.reference.localeCompare(b.reference))
  }
  return byCustomer
}

/** One ledger per currency for the period, starting from the balance brought forward. */
export function currencyLedgers(entries: LedgerEntry[], { from, to }: DateRange = {}): CurrencyLedger[] {
  return CURRENCY_ORDER.flatMap(currency => {
    const own = entries.filter(entry => entry.currency === currency && (!to || entry.date <= to))
    if (!own.length) return []
    const opening = total(own.filter(entry => from && entry.date < from), entry => entry.debit - entry.credit)
    let balance = opening
    const inPeriod = own.filter(entry => !from || entry.date >= from).map(entry => {
      balance = money(balance + entry.debit - entry.credit)
      return { ...entry, balance }
    })
    return [{
      currency, opening, entries: inPeriod, closing: balance,
      invoiced: total(inPeriod.filter(entry => entry.kind === 'INVOICE'), entry => entry.debit),
      charges: total(inPeriod.filter(entry => entry.kind === 'CHARGE'), entry => entry.debit),
      paid: total(inPeriod.filter(entry => entry.kind === 'PAYMENT'), entry => entry.credit - entry.debit),
    }]
  })
}

/** Invoices not fully paid on the last day of the period, oldest first. */
export function openInvoices(entries: LedgerEntry[], to?: string): OpenInvoice[] {
  const byShipment = new Map<string, OpenInvoice>()
  for (const entry of entries) {
    if (!entry.shipmentId || (to && entry.date > to)) continue
    const row = byShipment.get(entry.shipmentId) ?? {
      shipmentId: entry.shipmentId, trackingNumber: entry.trackingNumber, invoiceNumber: '', date: entry.date,
      currency: entry.currency, billed: 0, paid: 0, balance: 0,
    }
    if (entry.kind === 'INVOICE') { row.invoiceNumber = entry.reference; row.date = entry.date }
    row.billed = money(row.billed + entry.debit)
    row.paid = money(row.paid + entry.credit)
    row.balance = money(row.billed - row.paid)
    byShipment.set(entry.shipmentId, row)
  }
  return [...byShipment.values()].filter(row => row.balance > 0.005).sort((a, b) => a.date.localeCompare(b.date))
}

/** A balance as customers read it: money they are ahead by is marked CR (credit). */
export function formatBalance(balance: number, currency: Currency): string {
  return balance < -0.005 ? `${formatAmount(-balance, currency)} CR` : formatAmount(Math.max(0, balance), currency)
}

/** Plain numbers for Excel, so the columns can be added up. */
const plainAmount = (amount: number) => amount.toFixed(2)

const LEDGER_HEADERS = ['Date', 'Reference', 'Shipment', 'Description', 'Debit', 'Credit', 'Balance']

/** The ledger as tables, one per currency (an empty one when there is nothing yet). `plain` gives bare numbers (Excel). */
export function ledgerSections(ledgers: CurrencyLedger[], from = '', plain = false): ReportSection[] {
  if (!ledgers.length) return [{ headers: LEDGER_HEADERS, rows: [] }]
  return ledgers.map(ledger => {
    const amount = (value: number) => plain ? plainAmount(value) : value ? formatAmount(value, ledger.currency) : ''
    const balance = (value: number) => plain ? plainAmount(value) : formatBalance(value, ledger.currency)
    const rows = ledger.entries.map(entry => [entry.date, entry.reference, entry.trackingNumber, entry.description, amount(entry.debit), amount(entry.credit), balance(entry.balance)])
    if (from) rows.unshift([from, '', '', 'Balance brought forward', '', '', balance(ledger.opening)])
    rows.push(['', '', '', 'Closing balance', amount(money(ledger.invoiced + ledger.charges)), amount(ledger.paid), balance(ledger.closing)])
    return {
      title: `Ledger in ${ledger.currency}`,
      headers: LEDGER_HEADERS,
      rows, numeric: [4, 5, 6], totalRows: [rows.length - 1],
    }
  })
}

/** One line per customer and currency, then a total for each currency. */
export function allCustomersSection(customers: Customer[], entries: Map<string, LedgerEntry[]>, range: DateRange = {}): ReportSection {
  const lines = customers
    .flatMap(customer => currencyLedgers(entries.get(customer.id) ?? [], range).map(ledger => ({ name: customer.company || customer.name, code: customer.customerCode || '—', ledger })))
    .sort((a, b) => a.name.localeCompare(b.name))
  const billed = (ledger: CurrencyLedger) => ledger.invoiced + ledger.charges
  const row = (first: string, second: string, currency: Currency, own: CurrencyLedger[]) => [
    first, second, currency, formatBalance(total(own, item => item.opening), currency), formatAmount(total(own, billed), currency),
    formatAmount(total(own, item => item.paid), currency), formatBalance(total(own, item => item.closing), currency),
  ]
  const rows = lines.map(line => row(line.name, line.code, line.ledger.currency, [line.ledger]))
  const totals = CURRENCY_ORDER.flatMap(currency => {
    const own = lines.filter(line => line.ledger.currency === currency).map(line => line.ledger)
    return own.length ? [row('Total', '', currency, own)] : []
  })
  return {
    title: 'All customers',
    headers: ['Customer', 'Customer No', 'Currency', 'Opening balance', 'Billed', 'Paid', 'Closing balance'],
    rows: [...rows, ...totals], numeric: [3, 4, 5, 6], verbatim: [0], totalRows: totals.map((_, index) => rows.length + index),
  }
}
