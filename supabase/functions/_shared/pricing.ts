// Shipment and invoice arithmetic, shared by the app (src/lib/pricing.ts) and
// the ai-assistant Edge Function, so both always reach the same amounts.
export type Currency = 'USD' | 'TZS' | 'AED'

type DecimalInput = string | number

function plainDecimal(value: DecimalInput): string {
  const text = String(value).trim()
  if (!/[eE]/.test(text)) return text
  if (!Number.isFinite(Number(text))) throw new Error('Invalid decimal value.')
  return Number(text).toFixed(12).replace(/0+$/, '').replace(/\.$/, '')
}

function scaled(value: DecimalInput, scale: number): bigint {
  const text = plainDecimal(value)
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`Invalid decimal value: ${text}`)
  const negative = text.startsWith('-')
  const unsigned = negative ? text.slice(1) : text
  const [whole, fraction = ''] = unsigned.split('.')
  const kept = fraction.slice(0, scale).padEnd(scale, '0')
  const next = Number(fraction[scale] || '0')
  let result = BigInt(`${whole}${kept}` || '0')
  if (next >= 5) result += 1n
  return negative ? -result : result
}

function rescale(value: bigint, fromScale: number, toScale: number): bigint {
  if (fromScale === toScale) return value
  if (fromScale < toScale) return value * 10n ** BigInt(toScale - fromScale)
  const divisor = 10n ** BigInt(fromScale - toScale)
  const quotient = value / divisor
  const remainder = value % divisor
  return quotient + (remainder * 2n >= divisor ? 1n : 0n)
}

function asDecimal(value: bigint, scale: number): string {
  const negative = value < 0
  const absolute = negative ? -value : value
  if (scale === 0) return `${negative ? '-' : ''}${absolute}`
  const raw = absolute.toString().padStart(scale + 1, '0')
  const point = raw.length - scale
  return `${negative ? '-' : ''}${raw.slice(0, point)}.${raw.slice(point)}`
}

export function multiplyDecimal(
  left: DecimalInput,
  right: DecimalInput,
  resultScale = 2,
  inputScale = 6,
): string {
  const product = scaled(left, inputScale) * scaled(right, inputScale)
  return asDecimal(rescale(product, inputScale * 2, resultScale), resultScale)
}

export function calculateBaseAmount(measurement: DecimalInput, rateUsd: DecimalInput): string {
  return multiplyDecimal(measurement, rateUsd, 2, 6)
}

export function convertUsd(
  baseAmountUsd: DecimalInput,
  exchangeRate: DecimalInput,
  targetCurrency: Currency,
): string {
  const scale = targetCurrency === 'TZS' ? 0 : 2
  return multiplyDecimal(baseAmountUsd, exchangeRate, scale, 6)
}

export function invoiceAmountFor(
  baseAmountUsd: DecimalInput,
  currency: Currency,
  usdToTzs?: DecimalInput,
  usdToAed?: DecimalInput,
): string {
  if (currency === 'USD') return multiplyDecimal(baseAmountUsd, 1, 2, 6)
  const rate = currency === 'TZS' ? usdToTzs : usdToAed
  if (rate === undefined || Number(rate) <= 0) {
    throw new Error(`An exchange rate for ${currency} is not available.`)
  }
  return convertUsd(baseAmountUsd, rate, currency)
}

export function calculateCbm(
  lengthCm: DecimalInput,
  widthCm: DecimalInput,
  heightCm: DecimalInput,
  packages: DecimalInput,
): string {
  const values = [lengthCm, widthCm, heightCm, packages].map(Number)
  if (values.some(value => !Number.isFinite(value) || value <= 0)) return '0.0000'
  return ((values[0] * values[1] * values[2] * values[3]) / 1_000_000).toFixed(4)
}

export function asDatabaseDecimal(value: DecimalInput, scale: number): string {
  return asDecimal(scaled(value, scale), scale)
}

export interface PricedItem {
  quantity: DecimalInput
  chargeBasis?: 'MEASUREMENT' | 'PER_ITEM'
  /** Price per piece as entered, in priceCurrency. */
  unitPrice?: DecimalInput
  priceCurrency?: Currency
  /** unitPrice converted to USD (6 decimals). */
  unitPriceUsd?: DecimalInput
}

export interface UsdRates { usdToTzs?: DecimalInput; usdToAed?: DecimalInput }

/** round(price / rate, 6), like public.item_price_to_usd(). Undefined when the rate is missing. */
export function priceToUsd(price: DecimalInput, currency: Currency, rates: UsdRates): string | undefined {
  const rate = currency === 'USD' ? 1 : currency === 'TZS' ? rates.usdToTzs : rates.usdToAed
  if (rate === undefined || rate === '' || !(Number(rate) > 0) || !(Number(price) > 0)) return undefined
  const numerator = scaled(price, 6) * 10n ** 12n
  const denominator = scaled(rate, 6)
  const quotient = numerator / denominator
  const rounded = quotient + ((numerator % denominator) * 2n >= denominator ? 1n : 0n)
  return asDecimal(rescale(rounded, 12, 6), 6)
}

/** Fills unitPriceUsd from unitPrice/priceCurrency for items charged per piece. */
export function withUsdPrices<T extends PricedItem>(items: T[], rates: UsdRates): Array<T & { unitPriceUsd?: DecimalInput }> {
  return items.map(item => item.chargeBasis === 'PER_ITEM'
    ? { ...item, unitPriceUsd: priceToUsd(item.unitPrice ?? item.unitPriceUsd ?? 0, item.priceCurrency ?? 'USD', rates) }
    : item)
}

/** A per-piece line in the invoice currency, like public.item_line_in_currency():
 *  exact when the price is in that currency, otherwise its USD line at the invoice rate. */
export function itemLineInCurrency(item: PricedItem, currency: Currency, fx: DecimalInput): string {
  if (item.chargeBasis !== 'PER_ITEM') return currency === 'TZS' ? '0' : '0.00'
  const scale = currency === 'TZS' ? 0 : 2
  if ((item.priceCurrency ?? 'USD') === currency && Number(item.unitPrice ?? item.unitPriceUsd) > 0) {
    return multiplyDecimal(item.quantity, (item.unitPrice ?? item.unitPriceUsd) as DecimalInput, scale, 6)
  }
  return multiplyDecimal(itemLineAmountUsd(item), fx, scale, 6)
}

/** Invoice amount: weight/CBM charge converted, plus each per-piece line in the invoice currency. */
export function invoiceAmountWithItems(weightUsd: DecimalInput, items: PricedItem[], currency: Currency, fx: DecimalInput): string {
  const scale = currency === 'TZS' ? 0 : 2
  const parts = [multiplyDecimal(weightUsd, fx, scale, 6), ...items.map(item => itemLineInCurrency(item, currency, fx))]
  return asDecimal(parts.reduce((sum, value) => sum + scaled(value, scale), 0n), scale)
}

function addDecimals(values: string[], scale = 2): string {
  return asDecimal(values.reduce((sum, value) => sum + scaled(value, scale), 0n), scale)
}

/** quantity x price per piece, rounded to cents like the database does. */
export function itemLineAmountUsd(item: PricedItem): string {
  if (item.chargeBasis !== 'PER_ITEM') return '0.00'
  const price = Number(item.unitPriceUsd)
  const quantity = Number(item.quantity)
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) return '0.00'
  return multiplyDecimal(item.quantity, item.unitPriceUsd as DecimalInput, 2, 6)
}

/** Sum of every item charged per piece (e.g. phones). */
export function perItemAmountUsd(items: PricedItem[]): string {
  return addDecimals(items.map(itemLineAmountUsd))
}

/** Weight/CBM x rate, plus the items charged per piece. */
export function shipmentBaseAmountUsd(measurement: DecimalInput, rateUsd: DecimalInput, items: PricedItem[]): string {
  const freight = Number(measurement) > 0 && Number(rateUsd) > 0 ? calculateBaseAmount(measurement, rateUsd) : '0.00'
  return addDecimals([freight, perItemAmountUsd(items)])
}
