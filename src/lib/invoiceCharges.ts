import type { CargoExtraChargeInput, CargoExtraChargeType, Currency } from '../types'
import { multiplyDecimal, priceToUsd, type UsdRates } from './pricing.ts'

// Other charges added to a customer's invoice (transport, clearing, packing…).
// A line may be typed in USD, TZS or AED; it is saved in the invoice currency
// at the exchange rate of that invoice, and the typed amount is kept as a note.

export interface InvoiceChargeLine {
  /** Idempotency key: the same line can never be saved twice. */
  id: string
  chargeType: CargoExtraChargeType
  /** Name printed on the invoice; used when chargeType is "other". */
  label: string
  amount: string
  currency: Currency
}

/** Charge types a customer can be billed for. "Other" (own name) comes first. */
export const INVOICE_CHARGE_TYPES: CargoExtraChargeType[] = ['other', 'export_packing', 'pickup', 'forklift', 'warehouse', 'dg_packing']

export type InvoiceChargeSave = Omit<CargoExtraChargeInput, 'shipmentId' | 'direction' | 'paymentMethod'>

export function emptyInvoiceCharge(id: string, currency: Currency): InvoiceChargeLine {
  return { id, chargeType: 'other', label: '', amount: '', currency }
}

const isBlank = (line: InvoiceChargeLine) => line.chargeType === 'other' && !line.label.trim() && !line.amount.trim()

/** Lines the person filled in; an untouched line is ignored. */
export function filledInvoiceCharges(lines: InvoiceChargeLine[]): InvoiceChargeLine[] {
  return lines.filter(line => !isBlank(line))
}

/** The line in the invoice currency, or undefined when the amount or the rate is missing. */
export function chargeInInvoiceCurrency(line: InvoiceChargeLine, invoiceCurrency: Currency, rates: UsdRates): number | undefined {
  if (!/^\d+(\.\d+)?$/.test(line.amount.trim())) return undefined
  const scale = invoiceCurrency === 'TZS' ? 0 : 2
  let value: string
  if (line.currency === invoiceCurrency) {
    value = multiplyDecimal(line.amount.trim(), 1, 2)
  } else {
    const usd = priceToUsd(line.amount.trim(), line.currency, rates)
    const rate = invoiceCurrency === 'USD' ? 1 : invoiceCurrency === 'TZS' ? rates.usdToTzs : rates.usdToAed
    if (usd === undefined || !(Number(rate) > 0)) return undefined
    value = multiplyDecimal(usd, rate as string | number, scale, 6)
  }
  return Number(value) > 0 ? Number(value) : undefined
}

export function invoiceChargesTotal(lines: InvoiceChargeLine[], invoiceCurrency: Currency, rates: UsdRates): number {
  const total = filledInvoiceCharges(lines).reduce((sum, line) => sum + (chargeInInvoiceCurrency(line, invoiceCurrency, rates) ?? 0), 0)
  return Math.round(total * 100) / 100
}

/** The first problem to fix before saving, or null. */
export function invoiceChargesError(lines: InvoiceChargeLine[], invoiceCurrency: Currency, rates: UsdRates): string | null {
  for (const line of filledInvoiceCharges(lines)) {
    if (line.chargeType === 'other' && !line.label.trim()) return 'Enter a name for every charge.'
    if (!(Number(line.amount) > 0)) return 'Enter an amount greater than zero for every charge.'
    if (chargeInInvoiceCurrency(line, invoiceCurrency, rates) === undefined) {
      const missing = line.currency !== 'USD' && priceToUsd(line.amount, line.currency, rates) === undefined ? line.currency : invoiceCurrency
      return line.currency === invoiceCurrency || missing === 'USD'
        ? 'Enter an amount greater than zero for every charge.'
        : `An exchange rate for ${missing} is not available. Enter the charge in ${invoiceCurrency}.`
    }
  }
  return null
}

/** Validated lines ready to save, in the invoice currency. */
export function invoiceChargesToSave(lines: InvoiceChargeLine[], invoiceCurrency: Currency, rates: UsdRates, chargeDate: string): InvoiceChargeSave[] {
  return filledInvoiceCharges(lines).map(line => ({
    chargeType: line.chargeType,
    customLabel: line.chargeType === 'other' ? line.label.trim() : undefined,
    amount: chargeInInvoiceCurrency(line, invoiceCurrency, rates)!,
    currency: invoiceCurrency,
    chargeDate,
    note: line.currency === invoiceCurrency ? undefined : `Entered as ${line.currency} ${line.amount.trim()}`,
    idempotencyKey: line.id,
  }))
}

/** Reads charge lines from a stored draft; malformed lines are dropped. */
export function parseInvoiceCharges(raw: unknown): InvoiceChargeLine[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(value => {
    const line = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const chargeType = INVOICE_CHARGE_TYPES.find(type => type === line.chargeType)
    const currency = (['USD', 'TZS', 'AED'] as const).find(code => code === line.currency)
    if (typeof line.id !== 'string' || !line.id || !chargeType || !currency) return []
    return [{
      id: line.id, chargeType, currency,
      label: typeof line.label === 'string' ? line.label : '',
      amount: typeof line.amount === 'string' ? line.amount : '',
    }]
  })
}
