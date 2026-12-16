import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import PageHeader from '../components/PageHeader'
import { supabase } from '../lib/supabase'
import { useAppStore } from '../store/useAppStore'
import { useAuthStore } from '../store/useAuthStore'
import { getBusinessTimeZone } from '../lib/businessDate'
import type { Screen } from '../App'

interface Props { onNavigate: (s: Screen, id?: string) => void }

interface AuditRow {
  id: string
  action: string
  entity_type: string
  entity_id: string
  actor_name: string
  occurred_at: string
  details: Record<string, unknown> | null
}

const PAGE = 100

const ENTITY_LABELS: Record<string, string> = {
  shipment: 'Shipment', customer: 'Customer', payment: 'Payment', expense: 'Expense',
  packing_list: 'Packing list', journal_entry: 'Journal entry', other_income: 'Other income',
  company_settings: 'Company settings', staff: 'Staff',
}

/** "SHIPMENT_VOIDED" → "Shipment voided" */
export function actionLabel(action: string): string {
  const text = action.replace(/[_.]+/g, ' ').trim().toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function detailText(details: AuditRow['details']): string {
  if (!details || typeof details !== 'object') return ''
  const preferred = ['reason', 'tracking_number', 'trackingNumber', 'receipt_number', 'amount', 'currency', 'from', 'to', 'previous_status', 'new_status']
  const entries = Object.entries(details).filter(([, value]) => value !== null && value !== '' && typeof value !== 'object')
  entries.sort(([a], [b]) => {
    const ia = preferred.indexOf(a), ib = preferred.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  })
  return entries.slice(0, 5).map(([key, value]) => `${key.replace(/_/g, ' ')}: ${String(value)}`).join(' · ')
}

// Who did what: voids, deletions, refunds, invoice corrections, archived
// customers and more, as recorded by the database. Admins and Managers only.
export default function ActivityLog({ onNavigate }: Props) {
  const currentUser = useAuthStore(state => state.currentUser)
  const shipments = useAppStore(state => state.shipments)
  const customers = useAppStore(state => state.customers)
  const [rows, setRows] = useState<AuditRow[]>([])
  const [loading, setLoading] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [entityType, setEntityType] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [q, setQ] = useState('')
  const allowed = currentUser?.role === 'Admin' || currentUser?.role === 'Manager'

  async function load(offset: number) {
    setLoading(true)
    try {
      let query = supabase.from('business_audit_log')
        .select('id, action, entity_type, entity_id, actor_name, occurred_at, details')
        .order('occurred_at', { ascending: false })
        .order('id', { ascending: false })
      if (entityType) query = query.eq('entity_type', entityType)
      if (from) query = query.gte('occurred_at', `${from}T00:00:00`)
      if (to) query = query.lte('occurred_at', `${to}T23:59:59.999`)
      const { data, error } = await query.range(offset, offset + PAGE - 1)
      if (error) throw new Error(error.message)
      const page = (data ?? []) as AuditRow[]
      setRows(current => offset === 0 ? page : [...current, ...page])
      setHasMore(page.length === PAGE)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The activity log could not be loaded.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { if (allowed) void load(0) }, [allowed, entityType, from, to])

  const shipmentsById = useMemo(() => new Map(shipments.map(shipment => [shipment.id, shipment])), [shipments])
  const customersById = useMemo(() => new Map(customers.map(customer => [customer.id, customer])), [customers])
  const timeFormat = useMemo(() => new Intl.DateTimeFormat('en-GB', {
    timeZone: getBusinessTimeZone(), year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }), [])

  const visible = useMemo(() => {
    const lq = q.trim().toLowerCase()
    if (!lq) return rows
    return rows.filter(row => [row.action, row.actor_name, row.entity_id, detailText(row.details),
      shipmentsById.get(row.entity_id)?.trackingNumber, customersById.get(row.entity_id)?.company]
      .some(value => (value ?? '').toLowerCase().includes(lq)))
  }, [rows, q, shipmentsById, customersById])

  if (!allowed) {
    return <div className="app-page"><div className="rounded-2xl border border-red-200 bg-red-50 p-6"><h2 className="font-bold text-red-900">Access restricted</h2><p className="mt-2 text-sm text-red-800">The activity log is for Admins and Managers.</p></div></div>
  }

  function entityCell(row: AuditRow) {
    const label = ENTITY_LABELS[row.entity_type] ?? actionLabel(row.entity_type)
    if (row.entity_type === 'shipment') {
      const shipment = shipmentsById.get(row.entity_id)
      if (shipment) return <button type="button" onClick={() => onNavigate('shipment-detail', shipment.id)} className="font-mono text-xs font-semibold text-navy-700 hover:underline">{shipment.trackingNumber}</button>
    }
    if (row.entity_type === 'customer') {
      const customer = customersById.get(row.entity_id)
      if (customer) return <button type="button" onClick={() => onNavigate('customer-detail', customer.id)} className="text-xs font-semibold text-navy-700 hover:underline">{customer.company || customer.name}</button>
    }
    return <span className="text-xs text-slate-500">{label}</span>
  }

  return (
    <div className="app-page">
      <PageHeader title="Activity Log" description="Who voided, deleted, refunded, corrected or archived what, and when" />
      <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <input value={q} onChange={event => setQ(event.target.value)} placeholder="Search staff, action, tracking #…" className="form-input" />
        <select value={entityType} onChange={event => setEntityType(event.target.value)} className="form-input">
          <option value="">Everything</option>
          {Object.entries(ENTITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <input type="date" aria-label="From" title="From" value={from} onChange={event => setFrom(event.target.value)} className="form-input" />
        <input type="date" aria-label="To" title="To" value={to} onChange={event => setTo(event.target.value)} className="form-input" />
      </div>
      <div className="data-surface">
        <ul className="divide-y divide-slate-100">
          {visible.length === 0 && !loading && <li className="px-4 py-10 text-center text-sm text-slate-400">No activity found.</li>}
          {visible.map(row => (
            <li key={row.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[10rem_1fr_auto] sm:items-start sm:gap-4">
              <time className="text-xs text-slate-400" dateTime={row.occurred_at}>{timeFormat.format(new Date(row.occurred_at))}</time>
              <div className="min-w-0">
                <div className="font-semibold text-slate-800">{actionLabel(row.action)} <span className="font-normal text-slate-500">by {row.actor_name || 'System'}</span></div>
                {detailText(row.details) && <div className="mt-0.5 break-words text-xs text-slate-500">{detailText(row.details)}</div>}
              </div>
              <div className="sm:text-right">{entityCell(row)}</div>
            </li>
          ))}
        </ul>
        {(hasMore || loading) && (
          <div className="border-t border-slate-100 p-3 text-center">
            <button type="button" onClick={() => load(rows.length)} disabled={loading} className="secondary-button min-h-10">{loading ? 'Loading…' : 'Load more'}</button>
          </div>
        )}
      </div>
    </div>
  )
}
