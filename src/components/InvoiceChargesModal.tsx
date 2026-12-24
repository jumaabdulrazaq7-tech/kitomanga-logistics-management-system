import { useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { businessToday } from '../lib/businessDate'
import { emptyInvoiceCharge, filledInvoiceCharges, invoiceChargesError, invoiceChargesToSave, invoiceChargesTotal } from '../lib/invoiceCharges'
import { useAppStore } from '../store/useAppStore'
import { formatAmount, type Shipment } from '../types'
import InvoiceChargeLines from './InvoiceChargeLines'
import Modal from './Modal'

interface Props {
  shipment: Shipment
  /** The invoice's total before the new charges, including charges already added. */
  currentTotal: number
  onClose: () => void
}

/** Adds one or more other charges to an existing invoice. Mount it to open it. */
export default function InvoiceChargesModal({ shipment, currentTotal, onClose }: Props) {
  const addInvoiceCharges = useAppStore(state => state.addInvoiceCharges)
  const currency = shipment.invoiceCurrency ?? shipment.currency
  const rates = { usdToTzs: shipment.usdToTzsRateUsed, usdToAed: shipment.usdToAedRateUsed }
  const [lines, setLines] = useState(() => [emptyInvoiceCharge(crypto.randomUUID(), currency)])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submitting = useRef(false)
  const added = invoiceChargesTotal(lines, currency, rates)

  async function save() {
    const problem = filledInvoiceCharges(lines).length === 0 ? 'Add at least one charge.' : invoiceChargesError(lines, currency, rates)
    if (problem) { setError(problem); return }
    if (submitting.current) return
    submitting.current = true
    setSaving(true)
    setError('')
    try {
      await addInvoiceCharges(shipment.id, invoiceChargesToSave(lines, currency, rates, businessToday()))
      toast.success(`Charges added. The invoice total is now ${formatAmount(currentTotal + added, currency)}.`)
      onClose()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save cargo charge.')
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return (
    <Modal open title="Add Charges to Invoice" width="max-w-2xl" onClose={() => { if (!saving) onClose() }}>
      <div className="space-y-4">
        <p className="text-sm text-slate-500">Each charge is printed on the customer's invoice and added to the total due.</p>
        <InvoiceChargeLines lines={lines} onChange={next => { setLines(next); setError('') }} invoiceCurrency={currency} rates={rates} disabled={saving} />
        <div className="space-y-1.5 rounded-xl bg-slate-50 p-4 text-sm">
          <div className="flex justify-between gap-4"><span className="text-slate-500">Current invoice total</span><span className="tabular">{formatAmount(currentTotal, currency)}</span></div>
          <div className="flex justify-between gap-4"><span className="text-slate-500">New charges</span><span className="tabular">{formatAmount(added, currency)}</span></div>
          <div className="flex justify-between gap-4 border-t border-slate-200 pt-1.5 font-bold text-slate-800"><span>New invoice total</span><span className="tabular" data-testid="new-invoice-total">{formatAmount(currentTotal + added, currency)}</span></div>
        </div>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex gap-2">
          <button disabled={saving} onClick={onClose} className="secondary-button min-h-11 flex-1 disabled:opacity-50">Cancel</button>
          <button disabled={saving} onClick={() => { void save() }} className="primary-button min-h-11 flex-1 disabled:opacity-50">{saving ? 'Saving…' : 'Save Charges'}</button>
        </div>
      </div>
    </Modal>
  )
}
