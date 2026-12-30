import type { Currency } from './pricing.ts'

// "Send on WhatsApp" links (wa.me). They open WhatsApp on the staff member's
// phone or computer with the message ready; nothing is sent automatically.

/**
 * International digits for wa.me. Tanzanian numbers written locally
 * (07xx / 06xx) get the 255 country code; other numbers must already
 * include their country code.
 */
export function whatsappNumber(phone: string | undefined, defaultCountryCode = '255'): string | null {
  const raw = (phone ?? '').trim()
  if (!raw) return null
  let digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+')) return digits.length >= 8 ? digits : null
  if (digits.startsWith('00')) digits = digits.slice(2)
  else if (digits.startsWith('0')) digits = defaultCountryCode + digits.slice(1)
  else if (digits.length === 9) digits = defaultCountryCode + digits
  return digits.length >= 8 ? digits : null
}

export function whatsappLink(phone: string | undefined, message: string): string | null {
  const number = whatsappNumber(phone)
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : null
}

const money = (amount: number, currency: Currency) => currency === 'TZS'
  ? `TZS ${Math.round(amount).toLocaleString('en-US')}`
  : `${currency} ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function shipmentWhatsappMessage(input: {
  companyName: string
  customerName: string
  trackingNumber: string
  statusLabel: string
  balance: number
  currency: Currency
  trackingUrl: string
}): string {
  const lines = [
    `Habari ${input.customerName},`,
    `Mzigo wako ${input.trackingNumber} upo hatua: ${input.statusLabel}.`,
    input.balance > 0.005 ? `Salio la kulipa: ${money(input.balance, input.currency)}.` : 'Malipo yamekamilika. Asante!',
    `Fuatilia hapa: ${input.trackingUrl}`,
    '',
    input.companyName,
  ]
  return lines.join('\n')
}

export function statementWhatsappMessage(input: {
  companyName: string
  customerName: string
  owed: Partial<Record<Currency, number>>
  unpaidShipments: string[]
}): string {
  const owedLines = (Object.entries(input.owed) as Array<[Currency, number]>)
    .filter(([, amount]) => amount > 0.005)
    .map(([currency, amount]) => `- ${money(amount, currency)}`)
  const lines = [`Habari ${input.customerName},`]
  if (owedLines.length === 0) {
    lines.push('Hauna deni lolote kwetu kwa sasa. Asante kwa kufanya kazi nasi!')
  } else {
    lines.push('Hii ni taarifa ya salio lako:', ...owedLines)
    if (input.unpaidShipments.length) lines.push(`Mizigo: ${input.unpaidShipments.slice(0, 10).join(', ')}${input.unpaidShipments.length > 10 ? ' …' : ''}`)
    lines.push('Tafadhali wasiliana nasi kwa malipo. Asante.')
  }
  lines.push('', input.companyName)
  return lines.join('\n')
}
