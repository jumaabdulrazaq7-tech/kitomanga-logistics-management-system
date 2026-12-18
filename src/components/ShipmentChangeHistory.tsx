import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { buildShipmentHistory } from '../lib/shipmentHistory'
import type { CorrectionRow } from '../lib/shipmentHistory'
import type { Shipment } from '../types'

// "Change History": every status change and every edit of this shipment, with
// the staff member who made it, when, and (for edits) what changed.
export default function ShipmentChangeHistory({ shipment }: { shipment: Shipment }) {
  const [corrections, setCorrections] = useState<CorrectionRow[]>([])
  const [loadError, setLoadError] = useState(false)
  const revision = shipment.invoiceRevision ?? 1

  useEffect(() => {
    let active = true
    void supabase
      .from('shipment_invoice_corrections')
      .select('revision, reason, actor_name, created_at, before_snapshot, result')
      .eq('shipment_id', shipment.id)
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (!active) return
        if (error) { setLoadError(true); return }
        setLoadError(false)
        setCorrections((data ?? []) as CorrectionRow[])
      })
    return () => { active = false }
  }, [shipment.id, revision, shipment.createdAt])

  const entries = buildShipmentHistory(shipment.statusHistory, corrections)

  return (
    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden" data-testid="shipment-change-history">
      <div className="flex items-center gap-2 px-4 py-3.5 border-b border-slate-100 bg-slate-50">
        <span className="text-sm font-semibold text-slate-700">Change History</span>
        <span className="text-xs text-slate-400">Who changed what and when</span>
      </div>
      <div className="p-4">
        {loadError && <p className="mb-3 text-xs text-amber-700">Edit history could not be loaded. Refresh to try again.</p>}
        {entries.length === 0 && <p className="text-sm text-slate-400">No changes yet.</p>}
        <ol className="space-y-3">
          {entries.map((entry, index) => (
            <li key={`${entry.kind}-${entry.at}-${index}`} className="rounded-lg border border-slate-100 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className={`rounded px-1.5 py-0.5 font-semibold ${entry.kind === 'edit' ? 'bg-amber-100 text-amber-800' : 'bg-navy-50 text-navy-700'}`}>{entry.kind === 'edit' ? 'Edit' : 'Status'}</span>
                <span className="font-semibold text-slate-800">{entry.title}</span>
              </div>
              <div className="mt-1 text-xs text-slate-500">
                By <span className="font-semibold text-slate-700">{entry.by}</span> · {formatWhen(entry.at)}
              </div>
              {entry.reason && <div className="mt-1 text-xs text-slate-600"><span className="font-semibold">Reason:</span> {entry.reason}</div>}
              {entry.changes.length > 0 && (
                <ul className="mt-1.5 space-y-0.5 text-xs text-slate-600">
                  {entry.changes.map(change => (
                    <li key={change.field}><span className="font-medium text-slate-700">{change.field}:</span> <span className="line-through text-slate-400">{change.before}</span> → <span className="font-semibold text-slate-800">{change.after}</span></li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}

function formatWhen(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}
