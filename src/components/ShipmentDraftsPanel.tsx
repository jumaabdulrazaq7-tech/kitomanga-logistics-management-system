import { useState } from 'react'
import toast from 'react-hot-toast'
import type { Screen } from '../App'
import ConfirmDialog from './ConfirmDialog'
import { useShipmentDraftStore } from '../store/useShipmentDraftStore'
import { draftStepLabel, type ShipmentDraft } from '../lib/shipmentDraft'

interface Props {
  onNavigate: (screen: Screen, id?: string) => void
  /** Show at most this many drafts (with a count of the rest). */
  limit?: number
}

// Unfinished shipments the signed-in person started and left. They are not
// shipments yet: no number, no invoice, not in tracking or reports.
export default function ShipmentDraftsPanel({ onNavigate, limit }: Props) {
  const drafts = useShipmentDraftStore(state => state.drafts)
  const removeDraft = useShipmentDraftStore(state => state.remove)
  const [toDiscard, setToDiscard] = useState<ShipmentDraft | null>(null)
  const [busy, setBusy] = useState(false)

  if (drafts.length === 0) return null
  const shown = limit ? drafts.slice(0, limit) : drafts

  async function discard() {
    if (!toDiscard) return
    setBusy(true)
    try {
      await removeDraft(toDiscard.id)
      toast.success('Draft discarded.')
    } catch {
      toast.error('The draft could not be deleted on the server. Please try again.')
    } finally {
      setBusy(false)
      setToDiscard(null)
    }
  }

  return (
    <section className="premium-card overflow-hidden border-amber-200" aria-label="Unfinished shipments">
      <div className="flex flex-col gap-1 border-b border-amber-100 bg-amber-50/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div>
          <h2 className="text-sm font-semibold text-slate-800">Unfinished shipments (drafts)</h2>
          <p className="mt-0.5 text-xs text-slate-500">Saved automatically. They get a shipment number only when you finish and create them.</p>
        </div>
        <span className="text-xs font-semibold text-amber-700">{drafts.length} draft{drafts.length === 1 ? '' : 's'}</span>
      </div>
      <ul className="divide-y divide-slate-100">
        {shown.map(draft => (
          <li key={draft.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-slate-800">{draft.customerLabel || 'No customer yet'}</div>
              <div className="mt-0.5 text-xs text-slate-500">
                {draft.shippingMethod || 'Shipping method not chosen'} · {draftStepLabel(draft.step)} · Last saved {formatSaved(draft.updatedAt)}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button type="button" onClick={() => setToDiscard(draft)} className="min-h-11 rounded-lg border border-slate-200 px-3 text-sm text-slate-600 hover:bg-slate-50">Discard</button>
              <button type="button" onClick={() => onNavigate('create-shipment', draft.id)} className="primary-button min-h-11 px-4 text-sm">Continue</button>
            </div>
          </li>
        ))}
      </ul>
      {limit && drafts.length > shown.length && (
        <button type="button" onClick={() => onNavigate('shipments')} className="w-full border-t border-slate-100 px-4 py-3 text-left text-xs font-semibold text-navy-700 hover:bg-slate-50 sm:px-5">
          View all {drafts.length} drafts
        </button>
      )}
      <ConfirmDialog
        open={Boolean(toDiscard)}
        title="Discard this draft?"
        message={`Everything entered for ${toDiscard?.customerLabel || 'this unfinished shipment'} will be deleted. This cannot be undone.`}
        confirmLabel="Discard draft"
        busy={busy}
        onConfirm={() => { void discard() }}
        onCancel={() => setToDiscard(null)}
      />
    </section>
  )
}

function formatSaved(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const sameDay = date.toDateString() === new Date().toDateString()
  return sameDay
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
