import type { Shipment } from '../types'

export type ShipmentSort = 'newest' | 'oldest' | 'customer-asc' | 'customer-desc'

export const SHIPMENT_SORT_OPTIONS: Array<{ value: ShipmentSort; label: string }> = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'customer-asc', label: 'Customer A–Z' },
  { value: 'customer-desc', label: 'Customer Z–A' },
]

export function isShipmentSort(value: unknown): value is ShipmentSort {
  return SHIPMENT_SORT_OPTIONS.some(option => option.value === value)
}

// Case- and accent-insensitive, and "Customer 2" comes before "Customer 10".
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

/** Sorts by shipment date or by the customer name shown in the list. */
export function sortShipments<T extends Pick<Shipment, 'trackingNumber' | 'createdAt'>>(
  shipments: T[],
  sort: ShipmentSort,
  customerName: (shipment: T) => string,
): T[] {
  // Shipments with the same date follow their database-assigned number.
  const byDate = (a: T, b: T) => a.createdAt.localeCompare(b.createdAt) || collator.compare(a.trackingNumber, b.trackingNumber)
  // One customer's shipments are listed newest first in both directions.
  const byCustomer = (a: T, b: T) => collator.compare(customerName(a).trim(), customerName(b).trim())
  const sorted = [...shipments]
  switch (sort) {
    case 'oldest': return sorted.sort(byDate)
    case 'customer-asc': return sorted.sort((a, b) => byCustomer(a, b) || byDate(b, a))
    case 'customer-desc': return sorted.sort((a, b) => byCustomer(b, a) || byDate(b, a))
    default: return sorted.sort((a, b) => byDate(b, a))
  }
}
