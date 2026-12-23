import type { Shipment } from '../types'
import { statusRank } from '../types/index.ts'

export type ShipmentView = 'all' | 'in-progress' | 'not-fully-paid' | 'paid' | 'arrived' | 'on-hold'

/** The quick views on the Shipments screen, in display order. */
export const SHIPMENT_VIEWS: { value: ShipmentView; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'in-progress', label: 'In progress' },
  { value: 'not-fully-paid', label: 'Not fully paid' },
  { value: 'paid', label: 'Paid' },
  { value: 'arrived', label: 'Arrived' },
  { value: 'on-hold', label: 'On Hold' },
]

/**
 * Whether a shipment belongs to a view. Views may overlap (an arrived shipment
 * can also be unpaid). Voided shipments only appear under "All", because they
 * are neither moving nor owed. `balance` is the customer balance from
 * shipmentFinancialSummary().
 */
export function shipmentInView(
  shipment: Pick<Shipment, 'status' | 'isOnHold' | 'voidedAt'>,
  balance: number,
  view: ShipmentView,
): boolean {
  if (view === 'all') return true
  if (shipment.voidedAt) return false
  switch (view) {
    case 'in-progress': return shipment.status !== 'DELIVERED'
    case 'not-fully-paid': return balance > 0
    case 'paid': return balance <= 0
    case 'arrived': return statusRank(shipment.status) >= statusRank('ARRIVED') && shipment.status !== 'DELIVERED'
    case 'on-hold': return Boolean(shipment.isOnHold)
  }
}
