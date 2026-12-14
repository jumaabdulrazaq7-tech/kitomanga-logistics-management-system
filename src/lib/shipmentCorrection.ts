import type { Currency, Shipment } from '../types/index.ts'
import { calculateBaseAmount, invoiceAmountWithItems, multiplyDecimal, perItemAmountUsd, withUsdPrices, type UsdRates } from './pricing.ts'

export interface ShipmentCorrection {
  customerName: string
  customerPhone: string
  customerEmail: string
  origin: string
  destination: string
  destinationCity: string
  description: string
  notes: string
  /** Air Cargo: weight in kg. Sea Cargo: volume in CBM. This is what is charged. */
  measurement: string
  /** Sea Cargo only: the weight in kg. It is recorded but not charged. */
  weightKg?: string
  rateUsd: string
  currency: Currency
  exchangeRate: string
  exchangeRateDate: string
  otherCharges: string
  discount: string
  discountReason: string
  /** quantity, chargeBasis and priceCurrency are shown only; the server keeps
   *  its own. A new unitPrice (in priceCurrency) can be given for items charged per piece. */
  items: { id: string; description: string; quantity?: number; chargeBasis?: 'MEASUREMENT' | 'PER_ITEM'; priceCurrency?: Currency; unitPrice?: string }[]
}

export function correctionFromShipment(shipment: Shipment): ShipmentCorrection {
  return {
    customerName: shipment.customerNameSnapshot || '',
    customerPhone: shipment.customerPhoneSnapshot || '',
    customerEmail: shipment.customerEmailSnapshot || '',
    origin: shipment.origin, destination: shipment.destination, destinationCity: shipment.destinationCity,
    description: shipment.description, notes: shipment.notes || '',
    measurement: String(shipment.shipmentType === 'Air Cargo' ? shipment.weightKg : shipment.volumeCbm),
    ...(shipment.shipmentType === 'Sea Cargo' ? { weightKg: String(shipment.weightKg ?? 0) } : {}),
    rateUsd: String(shipment.appliedRateUsd ?? ''),
    currency: shipment.invoiceCurrency ?? shipment.currency,
    exchangeRate: String(shipment.selectedExchangeRate ?? (shipment.invoiceCurrency === 'TZS' ? shipment.usdToTzsRateUsed : shipment.invoiceCurrency === 'AED' ? shipment.usdToAedRateUsed : 1) ?? ''),
    exchangeRateDate: shipment.exchangeRateDate || '',
    otherCharges: String(shipment.otherCharges || 0), discount: String(shipment.discount || 0),
    discountReason: shipment.discountReason || '',
    items: shipment.items.map(item => item.chargeBasis === 'PER_ITEM'
      ? { id: item.id || '', description: item.description, quantity: item.quantity, chargeBasis: 'PER_ITEM' as const, priceCurrency: item.priceCurrency ?? 'USD', unitPrice: String(item.unitPrice ?? item.unitPriceUsd ?? '') }
      : { id: item.id || '', description: item.description }),
  }
}

/** The shipment's saved USD/TZS and USD/AED rates; the invoice currency uses the form's rate instead. */
export function correctionRates(shipment: Pick<Shipment, 'usdToTzsRateUsed' | 'usdToAedRateUsed'>): UsdRates {
  return { usdToTzs: shipment.usdToTzsRateUsed, usdToAed: shipment.usdToAedRateUsed }
}

export function correctionTotals(form: ShipmentCorrection, snapshot: UsdRates = {}) {
  const values = [form.measurement, form.rateUsd, form.exchangeRate, form.otherCharges, form.discount]
  if (values.some(value => !value.trim() || !Number.isFinite(Number(value)))) throw new Error('Enter valid numeric amounts.')
  const perItem = form.items.filter(item => item.chargeBasis === 'PER_ITEM')
  if (perItem.some(item => !Number.isFinite(Number(item.unitPrice)) || !(Number(item.unitPrice) > 0))) {
    throw new Error('Every item charged per piece needs a price per piece greater than zero.')
  }
  const rates: UsdRates = {
    usdToTzs: form.currency === 'TZS' ? form.exchangeRate : snapshot.usdToTzs,
    usdToAed: form.currency === 'AED' ? form.exchangeRate : snapshot.usdToAed,
  }
  const priced = withUsdPrices(perItem.map(item => ({
    quantity: item.quantity ?? 0, chargeBasis: 'PER_ITEM' as const, unitPrice: item.unitPrice, priceCurrency: item.priceCurrency ?? 'USD',
  })), rates)
  const missing = priced.find(item => item.unitPriceUsd === undefined)
  if (missing) throw new Error(`An exchange rate for ${missing.priceCurrency} is not available for this shipment.`)
  const perItemUsd = perItemAmountUsd(priced)
  if (Number(form.measurement) < 0 || Number(form.rateUsd) <= 0 || (Number(form.measurement) === 0 && Number(perItemUsd) === 0)) {
    throw new Error('Weight/CBM and the USD rate must be greater than zero.')
  }
  if (form.weightKg !== undefined && (!form.weightKg.trim() || !Number.isFinite(Number(form.weightKg)) || Number(form.weightKg) < 0)) {
    throw new Error('Weight (kg) must be zero or more.')
  }
  if (Number(form.otherCharges) < 0 || Number(form.discount) < 0) throw new Error('Charges and discount cannot be negative.')
  if (form.currency !== 'USD' && (Number(form.exchangeRate) <= 0 || !form.exchangeRateDate)) throw new Error('Enter a positive exchange rate and its date.')
  const weightUsd = calculateBaseAmount(form.measurement, form.rateUsd)
  const baseUsd = multiplyDecimal(Number(weightUsd) + Number(perItemUsd), 1, 2)
  const freight = Number(invoiceAmountWithItems(weightUsd, priced, form.currency, form.currency === 'USD' ? 1 : form.exchangeRate))
  const other = Number(multiplyDecimal(form.otherCharges, 1, 2))
  const discount = Number(multiplyDecimal(form.discount, 1, 2))
  const gross = Number(multiplyDecimal(freight + other, 1, 2))
  const net = Number(multiplyDecimal(gross - discount, 1, 2))
  if (net <= 0) throw new Error('The invoice after discount must be greater than zero.')
  if (Number(form.discount) > 0 && !form.discountReason.trim()) throw new Error('Enter a reason for the discount.')
  return { baseUsd: Number(baseUsd), weightUsd: Number(weightUsd), perItemUsd: Number(perItemUsd), freight, gross, net }
}

export function currencyChangeBlocker(hasPostedPayments: boolean, hasActiveCharges: boolean, hasPostedExpenses: boolean): string | null {
  if (hasPostedPayments) return 'Currency cannot change while posted payments exist. Resolve those payments through the refund/correction process first.'
  if (hasActiveCharges || hasPostedExpenses) return 'Currency cannot change while active cargo charges or posted shipment expenses exist. Correct those records first.'
  return null
}

