// Pure helpers for document sharing (no browser or Supabase imports, so they
// are unit-tested with node --test).

export type ShareDocumentType = 'INVOICE' | 'PAYMENT_RECEIPT' | 'GRN' | 'PACKING_LIST' | 'SHIPPING_LABEL' | 'STATEMENT' | 'OTHER'
export type ShareChannel = 'EMAIL' | 'WHATSAPP' | 'LINK'

export const SHARE_DOCUMENT_LABELS: Record<ShareDocumentType, string> = {
  INVOICE: 'Invoice',
  PAYMENT_RECEIPT: 'Payment Receipt',
  GRN: 'Goods Received Note',
  PACKING_LIST: 'Packing List',
  SHIPPING_LABEL: 'Shipping Label',
  STATEMENT: 'Customer Statement',
  OTHER: 'Document',
}

const SWAHILI_LABELS: Record<ShareDocumentType, string> = {
  INVOICE: 'Ankara (Invoice)',
  PAYMENT_RECEIPT: 'Risiti ya malipo',
  GRN: 'Hati ya kupokea mzigo (GRN)',
  PACKING_LIST: 'Orodha ya mizigo (Packing List)',
  SHIPPING_LABEL: 'Lebo ya mzigo',
  STATEMENT: 'Taarifa ya akaunti',
  OTHER: 'Hati',
}

export const SHARE_EXPIRY_CHOICES: Array<{ hours: number; label: string }> = [
  { hours: 24, label: '24 hours' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
]

/** A link to the app's shared-document page. The token is the only secret in it. */
export function shareLinkUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}/?document=${encodeURIComponent(token)}`
}

export function isShareToken(value: string | null | undefined): value is string {
  return /^[0-9a-f]{64}$/.test(value ?? '')
}

export function shareFileName(type: ShareDocumentType, number: string): string {
  const slug = `${SHARE_DOCUMENT_LABELS[type]}-${number}`.replace(/[^0-9A-Za-z_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
  return `${slug.slice(0, 110) || 'document'}.pdf`
}

export function isValidEmail(value: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim())
}

function formatExpiry(expiresAt: string, timeZone?: string): string {
  const date = new Date(expiresAt)
  if (Number.isNaN(date.getTime())) return expiresAt
  return new Intl.DateTimeFormat('en-GB', { timeZone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

interface MessageInput {
  companyName: string
  customerName?: string
  type: ShareDocumentType
  number: string
  link: string
  expiresAt: string
  timeZone?: string
  trackingNumber?: string
}

export function shareEmailSubject(input: Pick<MessageInput, 'companyName' | 'type' | 'number' | 'trackingNumber'>): string {
  const tracking = input.trackingNumber && input.trackingNumber !== input.number ? ` (Shipment ${input.trackingNumber})` : ''
  return `${SHARE_DOCUMENT_LABELS[input.type]} ${input.number}${tracking} — ${input.companyName}`
}

export function shareEmailMessage(input: MessageInput): string {
  const label = SHARE_DOCUMENT_LABELS[input.type]
  return [
    `Dear ${input.customerName?.trim() || 'Customer'},`,
    '',
    `Please find attached your ${label.toLowerCase()} ${input.number}${input.trackingNumber && input.trackingNumber !== input.number ? ` for shipment ${input.trackingNumber}` : ''}.`,
    '',
    `You can also view and download it securely here (link valid until ${formatExpiry(input.expiresAt, input.timeZone)}):`,
    input.link,
    '',
    'If you have any questions, simply reply to this email.',
    '',
    'Kind regards,',
    input.companyName,
  ].join('\n')
}

export function shareWhatsappMessage(input: MessageInput): string {
  return [
    `Habari ${input.customerName?.trim() || 'mteja wetu'},`,
    `${SWAHILI_LABELS[input.type]} yako ${input.number}${input.trackingNumber && input.trackingNumber !== input.number ? ` ya mzigo ${input.trackingNumber}` : ''} iko tayari.`,
    `Fungua au pakua hapa (kiungo salama, kinafanya kazi hadi ${formatExpiry(input.expiresAt, input.timeZone)}):`,
    input.link,
    '',
    'Asante kwa kufanya kazi nasi.',
    input.companyName,
  ].join('\n')
}
