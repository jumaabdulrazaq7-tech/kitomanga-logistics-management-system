// Proof of payment files (JPG, PNG or PDF, at most 5 MB). They are stored in
// the private Storage bucket `payment-receipts` at <payment id>/<time>.<ext>;
// the database keeps only the path and file details (payment_attachments).

export const PAYMENT_RECEIPT_BUCKET = 'payment-receipts'
export const PAYMENT_RECEIPT_MAX_BYTES = 5 * 1024 * 1024
export const PAYMENT_RECEIPT_ACCEPT = 'image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf'

const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' }
const BY_EXTENSION: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' }

/** The file's real type: the browser's MIME type, or its extension when the browser gives none. */
export function receiptMimeType(file: { name: string; type: string }): string | null {
  if (EXTENSIONS[file.type]) return file.type
  if (file.type && file.type !== 'application/octet-stream') return null
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  return BY_EXTENSION[extension] ?? null
}

/** Why a file cannot be used as a receipt, or null when it is fine. */
export function receiptFileError(file: { name: string; type: string; size: number }): string | null {
  if (!receiptMimeType(file)) return 'Use a JPG, PNG or PDF file.'
  if (file.size <= 0) return 'The file is empty.'
  if (file.size > PAYMENT_RECEIPT_MAX_BYTES) return 'The receipt must be 5 MB or smaller.'
  return null
}

export function receiptStoragePath(paymentId: string, mimeType: string, now = Date.now()): string {
  const extension = EXTENSIONS[mimeType]
  if (!extension) throw new Error('Use a JPG, PNG or PDF file.')
  if (!/^[0-9A-Za-z_-]{1,64}$/.test(paymentId)) throw new Error('This payment cannot take a receipt.')
  return `${paymentId}/${now}.${extension}`
}

export function isImageReceipt(mimeType: string | undefined): boolean {
  return mimeType === 'image/jpeg' || mimeType === 'image/png'
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** "Ref: …" is added to the payment note so the reference prints on the receipt. */
export function noteWithReference(note: string, reference: string): string {
  const cleanNote = note.trim()
  const cleanReference = reference.trim()
  if (!cleanReference) return cleanNote
  return cleanNote ? `${cleanNote} · Ref: ${cleanReference}` : `Ref: ${cleanReference}`
}
