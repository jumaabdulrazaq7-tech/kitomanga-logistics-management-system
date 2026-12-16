import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import PageHeader from '../components/PageHeader'
import { supabase } from '../lib/supabase'
import { useAuthStore } from '../store/useAuthStore'

// Reviews customers write on www.kitomangalogistics.com (often from the office QR
// poster). A review appears on the website only after an Admin or Manager
// approves it here. Approve/hide go through the RPC moderate_customer_review.
type ReviewStatus = 'pending' | 'approved' | 'hidden'
interface Review {
  id: string
  customer_name: string
  location: string | null
  rating: number
  comment: string
  language: string
  source: string
  status: ReviewStatus
  created_at: string
  reviewed_at: string | null
  reviewed_by_name: string | null
}

const TABS: { id: ReviewStatus; label: string }[] = [
  { id: 'pending', label: 'Waiting approval' },
  { id: 'approved', label: 'On website' },
  { id: 'hidden', label: 'Hidden' },
]

function Stars({ value }: { value: number }) {
  return (
    <span aria-label={`${value} of 5 stars`} className="text-base tracking-tight">
      {[1, 2, 3, 4, 5].map(n => (
        <span key={n} className={n <= value ? 'text-amber-500' : 'text-slate-300'}>★</span>
      ))}
    </span>
  )
}

export default function CustomerReviews() {
  const user = useAuthStore(s => s.currentUser)
  const canModerate = user?.role === 'Admin' || user?.role === 'Manager'
  const [reviews, setReviews] = useState<Review[]>([])
  const [tab, setTab] = useState<ReviewStatus>('pending')
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState('')

  async function load() {
    const { data, error } = await supabase
      .from('customer_reviews')
      .select('id,customer_name,location,rating,comment,language,source,status,created_at,reviewed_at,reviewed_by_name')
      .order('created_at', { ascending: false })
      .limit(500)
    if (error) throw new Error('Customer reviews are not available yet. Apply the customer reviews migration first.')
    setReviews(data as Review[])
  }

  useEffect(() => {
    load().catch(e => setMessage(e.message)).finally(() => setLoading(false))
  }, [])

  async function moderate(review: Review, status: ReviewStatus) {
    setBusyId(review.id)
    try {
      const { error } = await supabase.rpc('moderate_customer_review', { p_review_id: review.id, p_status: status })
      if (error) throw new Error(error.message)
      toast.success(status === 'approved' ? 'Review is now on the website' : status === 'hidden' ? 'Review hidden' : 'Review moved back to waiting')
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Request failed.')
    } finally {
      setBusyId(null)
    }
  }

  const counts = useMemo(() => {
    const c: Record<ReviewStatus, number> = { pending: 0, approved: 0, hidden: 0 }
    for (const r of reviews) c[r.status]++
    return c
  }, [reviews])
  const approved = reviews.filter(r => r.status === 'approved')
  const average = approved.length ? (approved.reduce((s, r) => s + r.rating, 0) / approved.length).toFixed(1) : '—'
  const shown = reviews.filter(r => r.status === tab)

  return (
    <div className="app-page space-y-6">
      <PageHeader
        title="Customer Reviews"
        description={`${counts.pending} waiting · ${counts.approved} on website · average ${average} ★`}
      />
      {!canModerate && (
        <div className="rounded-xl bg-navy-50 p-4 text-sm text-navy-900">Only an Admin or Manager can approve or hide reviews.</div>
      )}
      {message && <div role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{message}</div>}

      <div className="flex flex-wrap gap-2" role="tablist">
        {TABS.map(t => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`rounded-full px-4 py-2 text-sm font-semibold transition ${tab === t.id ? 'bg-navy-800 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}
          >
            {t.label} <span className="ml-1 opacity-70">{counts[t.id]}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="premium-card p-6 text-sm text-slate-500">Loading reviews…</div>
      ) : shown.length === 0 ? (
        <div className="premium-card p-6 text-sm text-slate-500">No reviews here.</div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {shown.map(r => (
            <article key={r.id} className="premium-card flex flex-col gap-3 p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-bold text-slate-900">{r.customer_name}</div>
                  <div className="text-xs text-slate-500">
                    {r.location ? `${r.location} · ` : ''}{new Date(r.created_at).toLocaleString()} · {r.source === 'qr' ? 'Office QR code' : 'Website'} · {r.language === 'sw' ? 'Kiswahili' : 'English'}
                  </div>
                </div>
                <Stars value={r.rating} />
              </div>
              <p className="whitespace-pre-line text-sm text-slate-700">{r.comment}</p>
              {r.reviewed_by_name && r.reviewed_at && (
                <div className="text-xs text-slate-400">
                  {r.status === 'approved' ? 'Approved' : 'Hidden'} by {r.reviewed_by_name} · {new Date(r.reviewed_at).toLocaleString()}
                </div>
              )}
              {canModerate && (
                <div className="mt-auto flex flex-wrap gap-2 pt-1">
                  {r.status !== 'approved' && (
                    <button disabled={busyId === r.id} onClick={() => void moderate(r, 'approved')} className="primary-button min-h-10 px-4 text-sm disabled:opacity-50">
                      Approve · show on website
                    </button>
                  )}
                  {r.status !== 'hidden' && (
                    <button disabled={busyId === r.id} onClick={() => void moderate(r, 'hidden')} className="rounded-xl border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">
                      Hide
                    </button>
                  )}
                  {r.status !== 'pending' && (
                    <button disabled={busyId === r.id} onClick={() => void moderate(r, 'pending')} className="rounded-xl border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                      Move back to waiting
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
