/**
 * Document numbers (shipment, invoice, receipt, packing list, customer) are
 * allocated by the database — see
 * supabase/migrations/20261201090000_kml_document_numbering_and_settings.sql.
 * The browser never generates them, because client-side counters are not
 * safe when two staff members save at the same time.
 *
 * The helpers below only format previews (e.g. in Company Settings) using
 * the same layout the server uses: PREFIX-YYYYMMDD-0001, or PREFIX-0001 for
 * customer numbers.
 */

/** Uppercases and strips anything but A-Z, 0-9 and dashes from a prefix. */
export function normalizeDocumentPrefix(prefix: string): string {
  return prefix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '')
}

/** Example of a dated document number, e.g. KML-INV-20261201-0001. */
export function previewDatedNumber(prefix: string, date = new Date(), sequence = 1): string {
  const yyyy = String(date.getFullYear())
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${normalizeDocumentPrefix(prefix)}-${yyyy}${mm}${dd}-${String(sequence).padStart(4, '0')}`
}

/** Example of an undated running number, e.g. KML-CUS-0001. */
export function previewRunningNumber(prefix: string, sequence = 1): string {
  return `${normalizeDocumentPrefix(prefix)}-${String(sequence).padStart(4, '0')}`
}

export function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export function nowISO(): string {
  return new Date().toISOString().slice(0, 16).replace('T', ' ')
}

export function todayDate(): string {
  return new Date().toISOString().slice(0, 10)
}
