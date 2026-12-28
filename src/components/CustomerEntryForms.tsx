import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import type { CustomerShipmentRow } from '../lib/customerAccount'
import { useAccountingStore } from '../store/useAccountingStore'
import { useAppStore } from '../store/useAppStore'
import { formatAmount, paymentMethodOptions } from '../types'
import type { Currency, Customer } from '../types'
import AccountEntryForm, { type AccountEntryValues } from './AccountEntryForm'

interface Props {
  customer: Customer
  currency: Currency
  /** The customer's shipment rows from customerAccountSummary(). */
  rows: CustomerShipmentRow[]
}

/** Money reports are read from the journals, which these entries just changed. */
const refreshBooks = () => { void useAccountingStore.getState().loadAccounting().catch(error => console.error('[CustomerEntryForms] books refresh failed:', error)) }

/**
 * Cr side: the customer paid. Saved as a normal payment over the oldest unpaid
 * invoices, so receipts, balances and the Cash / Bank side are all done.
 */
export function CustomerPaymentEntry({ customer, currency, rows }: Props) {
  const { settings, addCustomerPayment } = useAppStore()
  const methods = paymentMethodOptions(settings)
  const [method, setMethod] = useState(methods.includes('Cash') ? 'Cash' : methods[0])
  const owed = useMemo(() => Math.round(rows
    .filter(row => !row.voided && row.currency === currency && row.shipment.accountingJournalEntryId && row.financial.balance > 0.005)
    .reduce((sum, row) => sum + row.financial.balance, 0) * 100) / 100, [rows, currency])
  if (owed <= 0) return null

  async function save({ date, details, amount, idempotencyKey }: AccountEntryValues) {
    const saved = await addCustomerPayment({ customerId: customer.id, amount, currency, method, date, note: details || undefined, idempotencyKey })
    toast.success(`${saved.allocations.length} receipt${saved.allocations.length === 1 ? '' : 's'} recorded: ${formatAmount(saved.amount, saved.currency)}`)
    refreshBooks()
  }

  return (
    <AccountEntryForm side="Cr" openLabel="+ Enter payment (Cr)" currency={currency} detailsPlaceholder="Optional note"
      debitName={method === 'Cash' ? 'Cash' : 'Bank'} creditName={<span translate="no">{customer.company || customer.name}</span>}
      check={amount => amount > owed + 0.01 ? `The most this customer owes is ${formatAmount(owed, currency)}.` : ''}
      note="Pays the oldest invoices first and makes a receipt for each one." onSave={save}>
      <label className="block text-xs font-medium text-slate-500">Paid by<select value={method} onChange={event => setMethod(event.target.value)} className="form-input mt-1">
        {methods.map(option => <option key={option} value={option}>{option}</option>)}
      </select></label>
    </AccountEntryForm>
  )
}

/** Dr side: something more is charged to the customer, on one of their invoices. */
export function CustomerChargeEntry({ customer, currency, rows }: Props) {
  const addInvoiceCharges = useAppStore(state => state.addInvoiceCharges)
  const invoices = rows.filter(row => !row.voided && row.currency === currency)
  const [shipmentId, setShipmentId] = useState('')
  const chosen = invoices.find(row => row.shipment.id === shipmentId) ?? invoices[0]
  if (!chosen) return null
  const revenue = chosen.shipment.shipmentType === 'Air Cargo' ? 'Air Cargo Revenue' : chosen.shipment.shipmentType === 'Sea Cargo' ? 'Sea Cargo Revenue' : 'Other Service Revenue'

  async function save({ date, details, amount, idempotencyKey }: AccountEntryValues) {
    await addInvoiceCharges(chosen.shipment.id, [{ chargeType: 'other', customLabel: details, amount, currency, chargeDate: date, idempotencyKey }])
    toast.success(`Charge of ${formatAmount(amount, currency)} added to the invoice.`)
    refreshBooks()
  }

  return (
    <AccountEntryForm side="Dr" openLabel="+ Enter charge (Dr)" currency={currency} detailsRequired detailsPlaceholder="What the customer is charged for"
      debitName={<span translate="no">{customer.company || customer.name}</span>} creditName={revenue}
      check={() => ''} note="The charge is printed on the invoice you choose." onSave={save}>
      <label className="block text-xs font-medium text-slate-500">Invoice<select value={chosen.shipment.id} onChange={event => setShipmentId(event.target.value)} className="form-input mt-1">
        {invoices.map(({ shipment }) => <option key={shipment.id} value={shipment.id}>{shipment.invoiceNumber || shipment.trackingNumber}</option>)}
      </select></label>
    </AccountEntryForm>
  )
}
