// "Today" for the business, in the company's time zone (Company Settings →
// "Time zone for the date in numbers", Asia/Dubai by default), so dates on
// forms and the dashboard match the dates the database puts on documents
// instead of switching at midnight UTC.

export const DEFAULT_BUSINESS_TIME_ZONE = 'Asia/Dubai'

let businessTimeZone = DEFAULT_BUSINESS_TIME_ZONE

function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

export function setBusinessTimeZone(zone: string | undefined | null): void {
  const trimmed = (zone ?? '').trim()
  businessTimeZone = trimmed && isValidTimeZone(trimmed) ? trimmed : DEFAULT_BUSINESS_TIME_ZONE
}

export function getBusinessTimeZone(): string {
  return businessTimeZone
}

/** YYYY-MM-DD of `at` in the given (or the company's) time zone. */
export function businessDate(at: Date = new Date(), zone: string = businessTimeZone): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: isValidTimeZone(zone) ? zone : DEFAULT_BUSINESS_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(at)
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** Today's date (YYYY-MM-DD) in the company's time zone. */
export function businessToday(): string {
  return businessDate()
}
