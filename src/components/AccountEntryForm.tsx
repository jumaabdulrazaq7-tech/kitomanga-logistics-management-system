import { useRef, useState, type ReactNode } from 'react'
import { businessToday } from '../lib/businessDate'
import { formatAmount } from '../types'
import type { Currency } from '../types'

export interface AccountEntryValues { date: string; details: string; amount: number; idempotencyKey: string }

interface Props {
  side: 'Dr' | 'Cr'
  /** Button that opens the form, e.g. "Enter payment (Cr)". */
  openLabel: string
  currency: Currency
  detailsRequired?: boolean
  detailsPlaceholder: string
  /** Fields for the other side of the entry (method, invoice or account). */
  children: ReactNode
  /** Name of the account on each side; an empty one has not been chosen yet. */
  debitName: ReactNode
  creditName: ReactNode
  /** Returns what is missing before the entry can be saved, or ''. */
  check: (amount: number) => string
  onSave: (values: AccountEntryValues) => Promise<void>
  note?: ReactNode
}

/** An entry typed straight onto one side of a T account. The other side is shown, and posted, with it. */
export default function AccountEntryForm({ side, openLabel, currency, detailsRequired, detailsPlaceholder, children, debitName, creditName, check, onSave, note }: Props) {
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState(businessToday())
  const [details, setDetails] = useState('')
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // The same key is sent again on a retry, so an entry is never posted twice.
  const key = useRef(crypto.randomUUID())
  const busy = useRef(false)
  const value = Math.round(Number(amount) * 100) / 100

  if (!open) return <button type="button" onClick={() => setOpen(true)} className="secondary-button min-h-10 w-full text-xs">{openLabel}</button>

  async function save() {
    if (busy.current) return
    const problem = !Number.isFinite(value) || value <= 0 ? 'Enter an amount greater than zero.'
      : !date ? 'Choose the entry date.'
        : detailsRequired && !details.trim() ? 'Write what the entry is for.'
          : check(value)
    if (problem) { setError(problem); return }
    busy.current = true
    setSaving(true)
    setError('')
    try {
      await onSave({ date, details: details.trim(), amount: value, idempotencyKey: key.current })
      key.current = crypto.randomUUID()
      setDetails(''); setAmount(''); setOpen(false)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The entry could not be posted.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const shown = formatAmount(Number.isFinite(value) && value > 0 ? value : 0, currency)
  return (
    <form data-testid={`entry-form-${side}`} className="space-y-2.5" onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset disabled={saving} className="space-y-2.5">
        <div className="grid grid-cols-2 gap-2.5">
          <label className="text-xs font-medium text-slate-500">Date<input type="date" value={date} max={businessToday()} onChange={event => setDate(event.target.value)} className="form-input mt-1" /></label>
          <label className="text-xs font-medium text-slate-500">{`Amount (${currency})`}<input autoFocus type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={event => { setAmount(event.target.value); setError('') }} className="form-input mt-1" /></label>
        </div>
        {children}
        <label className="block text-xs font-medium text-slate-500">Details<input value={details} onChange={event => { setDetails(event.target.value); setError('') }} placeholder={detailsPlaceholder} className="form-input mt-1" /></label>
      </fieldset>
      <dl className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600" data-testid="double-entry">
        <div className="flex justify-between gap-3"><dt className="min-w-0"><b>Dr</b> <span>{debitName || '—'}</span></dt><dd className="shrink-0 tabular">{shown}</dd></div>
        <div className="mt-1 flex justify-between gap-3 pl-4"><dt className="min-w-0"><b>Cr</b> <span>{creditName || '—'}</span></dt><dd className="shrink-0 tabular">{shown}</dd></div>
      </dl>
      {note && <p className="text-[11px] text-slate-500">{note}</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-600">{error}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={saving} onClick={() => { setOpen(false); setError('') }} className="secondary-button min-h-11 text-xs">Cancel</button>
        <button type="submit" disabled={saving} className="primary-button min-h-11 text-xs">{saving ? 'Posting…' : 'Post entry'}</button>
      </div>
    </form>
  )
}
