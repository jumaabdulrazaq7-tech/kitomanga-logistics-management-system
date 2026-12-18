import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import Modal from './Modal'
import { useAppStore } from '../store/useAppStore'
import { businessToday } from '../lib/businessDate'
import { formatAmount } from '../types'
import type { CombinedInvoice, Currency, Customer } from '../types'
import type { CustomerShipmentRow } from '../lib/customerAccount'

interface Props {
  open: boolean
  onClose: () => void
  customer: Customer
  /** The customer's shipment rows from customerAccountSummary(). */
  rows: CustomerShipmentRow[]
  /** Called with the new invoice so the profile can show its PDF. */
  onCreated: (invoice: CombinedInvoice) => void
}

const CURRENCY_ORDER: Currency[] = ['USD', 'TZS', 'AED']

/**
 * "Combine invoices": merges a customer's unpaid shipment invoices in one
 * currency into one invoice for the whole debt. Every unpaid invoice is ticked
 * to start with; untick any that should stay out. The server allocates the
 * number and saves what each shipment still owes.
 */
export default function CombinedInvoiceModal({ open, onClose, customer, rows, onCreated }: Props) {
  const createCombinedInvoice = useAppStore(state => state.createCombinedInvoice)

  const openByCurrency = useMemo(() => {
    const result: Partial<Record<Currency, CustomerShipmentRow[]>> = {}
    const payable = rows
      .filter(row => !row.voided && row.shipment.accountingJournalEntryId && row.financial.balance > 0.005)
      .sort((a, b) => a.shipment.createdAt.localeCompare(b.shipment.createdAt) || a.shipment.id.localeCompare(b.shipment.id))
    for (const row of payable) (result[row.currency] ??= []).push(row)
    return result
  }, [rows])
  const currencies = CURRENCY_ORDER.filter(currency => openByCurrency[currency]?.length)

  const [currency, setCurrency] = useState<Currency | ''>(currencies[0] ?? '')
  const activeCurrency = currency && openByCurrency[currency]?.length ? currency : currencies[0]
  const openRows = useMemo(() => activeCurrency ? openByCurrency[activeCurrency] ?? [] : [], [activeCurrency, openByCurrency])
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set())
  const chosen = openRows.filter(row => !excluded.has(row.shipment.id))
  const total = Math.round(chosen.reduce((sum, row) => sum + row.financial.balance, 0) * 100) / 100

  const [issueDate, setIssueDate] = useState(businessToday())
  const [dueDate, setDueDate] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [attemptKey, setAttemptKey] = useState(() => crypto.randomUUID())

  function reset() {
    setExcluded(new Set()); setNote(''); setDueDate(''); setError('')
    setAttemptKey(crypto.randomUUID())
  }

  function close() {
    if (saving) return
    reset()
    onClose()
  }

  function pickCurrency(next: Currency) {
    setCurrency(next)
    setExcluded(new Set())
    setError('')
    setAttemptKey(crypto.randomUUID())
  }

  function toggle(id: string) {
    setError('')
    setAttemptKey(crypto.randomUUID())
    setExcluded(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function save() {
    if (!activeCurrency || saving) return
    if (!chosen.length) { setError('Tick at least one invoice.'); return }
    if (!issueDate) { setError('Choose the invoice date.'); return }
    if (dueDate && dueDate < issueDate) { setError('The due date cannot be before the invoice date.'); return }
    setError('')
    setSaving(true)
    try {
      const invoice = await createCombinedInvoice({
        customerId: customer.id,
        currency: activeCurrency,
        shipmentIds: chosen.map(row => row.shipment.id),
        issueDate,
        dueDate: dueDate || undefined,
        note: note.trim() || undefined,
        idempotencyKey: attemptKey,
      })
      toast.success(`Combined invoice ${invoice.invoiceNumber} created: ${formatAmount(invoice.totalDue, invoice.currency)}`)
      reset()
      onClose()
      onCreated(invoice)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The combined invoice could not be created.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={close} title="Combine invoices" width="max-w-xl">
      {!activeCurrency ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">This customer has no unpaid invoices to combine.</p>
          <button type="button" onClick={close} className="secondary-button min-h-11 w-full">Close</button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">
            Makes one invoice for everything this customer still owes on the ticked shipments. The shipment invoices stay as they are; paying the combined invoice pays them, oldest first.
          </p>
          {currencies.length > 1 && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Currency</label>
              <div className="flex flex-wrap gap-1.5">
                {currencies.map(option => (
                  <button key={option} type="button" onClick={() => pickCurrency(option)}
                    className={`min-h-10 rounded-lg px-3 text-xs font-semibold ${option === activeCurrency ? 'text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                    style={option === activeCurrency ? { backgroundColor: 'var(--kml-navy)' } : undefined}>
                    {option} · {formatAmount(openByCurrency[option]!.reduce((sum, row) => sum + row.financial.balance, 0), option)}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-slate-400">One combined invoice per currency, because invoices are paid in their own currency.</p>
            </div>
          )}

          <div className="rounded-lg border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-500">
              <span>{chosen.length} of {openRows.length} unpaid invoice{openRows.length === 1 ? '' : 's'}</span>
              <span>Total: <span className="text-red-600">{formatAmount(total, activeCurrency)}</span></span>
            </div>
            <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto" data-testid="combined-invoice-shipments">
              {openRows.map(row => (
                <li key={row.shipment.id}>
                  <label className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 text-xs hover:bg-slate-50">
                    <input type="checkbox" checked={!excluded.has(row.shipment.id)} onChange={() => toggle(row.shipment.id)}
                      className="size-4 shrink-0 accent-[var(--kml-primary)]" aria-label={`Include ${row.shipment.trackingNumber}`} />
                    <div className="min-w-0 flex-1">
                      <div className="font-mono font-bold text-navy-700">{row.shipment.invoiceNumber || row.shipment.trackingNumber}</div>
                      <div className="truncate text-slate-500">{row.shipment.trackingNumber} · {row.shipment.createdAt.slice(0, 10)} · {row.shipment.description}</div>
                    </div>
                    <div className="shrink-0 text-right font-semibold tabular text-red-600">{formatAmount(row.financial.balance, activeCurrency)}</div>
                  </label>
                </li>
              ))}
            </ul>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Invoice date</label>
              <input type="date" value={issueDate} onChange={event => setIssueDate(event.target.value)} className="form-input" aria-label="Invoice date" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Due date</label>
              <input type="date" value={dueDate} min={issueDate} onChange={event => setDueDate(event.target.value)} className="form-input" aria-label="Due date" />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Note on the invoice</label>
            <input value={note} onChange={event => setNote(event.target.value)} placeholder="Optional, e.g. Please pay by bank transfer" className="form-input" aria-label="Note on the invoice" />
          </div>
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-600" role="alert">{error}</p>}
          <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row">
            <button type="button" onClick={close} disabled={saving} className="secondary-button min-h-11 flex-1">Cancel</button>
            <button type="button" onClick={() => void save()} disabled={saving || !chosen.length} className="primary-button min-h-11 flex-1 disabled:opacity-50">
              {saving ? 'Creating…' : `Create invoice for ${formatAmount(total, activeCurrency)}`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
