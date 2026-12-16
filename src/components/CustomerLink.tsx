import type { MouseEvent, ReactNode } from 'react'
import type { Screen } from '../App'

interface Props {
  customerId?: string
  onNavigate: (s: Screen, id?: string) => void
  children: ReactNode
  className?: string
}

/**
 * A customer name that opens the customer's profile. Falls back to plain text
 * when the customer record is gone (for example a deleted shipment's payment).
 */
export default function CustomerLink({ customerId, onNavigate, children, className = '' }: Props) {
  if (!customerId) return <span className={className}>{children}</span>
  function open(event: MouseEvent) {
    // Rows in tables also open something on click; the name wins.
    event.stopPropagation()
    onNavigate('customer-detail', customerId)
  }
  return (
    <button type="button" onClick={open} title="Open customer profile" className={`customer-link text-left hover:underline hover:text-navy-700 focus-visible:underline ${className}`}>
      {children}
    </button>
  )
}
