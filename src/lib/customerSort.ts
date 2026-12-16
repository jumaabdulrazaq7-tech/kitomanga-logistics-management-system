import type { Customer } from '../types'

export type CustomerSort = 'name-asc' | 'name-desc' | 'newest' | 'oldest'

export const CUSTOMER_SORT_OPTIONS: Array<{ value: CustomerSort; label: string }> = [
  { value: 'name-asc', label: 'Name A–Z' },
  { value: 'name-desc', label: 'Name Z–A' },
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
]

export function isCustomerSort(value: unknown): value is CustomerSort {
  return CUSTOMER_SORT_OPTIONS.some(option => option.value === value)
}

// Case- and accent-insensitive, and "Customer 2" comes before "Customer 10".
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

/**
 * Sorts the whole customer list (every row is loaded from the database), so
 * paging then shows A–Z across all pages, not just within the visible page.
 */
export function sortCustomers<T extends Pick<Customer, 'id' | 'name' | 'company' | 'createdAt'> & { customerCode?: string }>(customers: T[], sort: CustomerSort): T[] {
  const byName = (a: T, b: T) =>
    collator.compare(a.name.trim(), b.name.trim())
    || collator.compare((a.company ?? '').trim(), (b.company ?? '').trim())
    || a.id.localeCompare(b.id)
  // Customers added on the same day keep their database order (KML-CUS-0001, 0002…).
  const byCreated = (a: T, b: T) =>
    a.createdAt.localeCompare(b.createdAt)
    || collator.compare(a.customerCode ?? '', b.customerCode ?? '')
    || a.id.localeCompare(b.id)
  const sorted = [...customers]
  switch (sort) {
    case 'name-desc': return sorted.sort((a, b) => byName(b, a))
    case 'newest': return sorted.sort((a, b) => byCreated(b, a))
    case 'oldest': return sorted.sort(byCreated)
    default: return sorted.sort(byName)
  }
}
