import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { buildLoginSessions, sessionDuration } from '../lib/loginHistory'
import type { LoginEventRow } from '../lib/loginHistory'
import type { User } from '../types'

// Login History: when each staff member signed in and out (latest 500 events).
export default function StaffLoginHistory({ users }: { users: readonly User[] }) {
  const [events, setEvents] = useState<LoginEventRow[]>([])
  const [staffId, setStaffId] = useState('')
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let active = true
    let query = supabase
      .from('staff_login_events')
      .select('staff_id, staff_name, event, occurred_at, user_agent')
      .order('occurred_at', { ascending: false })
      .limit(500)
    if (staffId) query = query.eq('staff_id', staffId)
    void query.then(({ data, error }) => {
      if (!active) return
      if (error) { setState('error'); return }
      setEvents((data ?? []) as LoginEventRow[])
      setState('ready')
    })
    return () => { active = false }
  }, [staffId, reloadKey])

  const sessions = useMemo(() => buildLoginSessions(events), [events])

  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-slate-200 bg-white" data-testid="staff-login-history">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold text-slate-800">Login History</h2>
          <p className="mt-0.5 text-xs text-slate-500">When each user logged in and logged out. Closing the app without pressing Log out shows no logout time.</p>
        </div>
        <div className="flex gap-2">
          <select aria-label="Filter login history by staff" className="form-input min-h-10 text-xs" value={staffId} onChange={event => { setState('loading'); setStaffId(event.target.value) }}>
            <option value="">All staff</option>
            {users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
          </select>
          <button type="button" onClick={() => { setState('loading'); setReloadKey(key => key + 1) }} className="min-h-10 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100">Refresh</button>
        </div>
      </div>
      {state === 'error' && <p className="px-4 py-4 text-sm text-red-700">Login history could not be loaded. Try Refresh.</p>}
      {state === 'ready' && sessions.length === 0 && <p className="px-4 py-4 text-sm text-slate-500">No logins recorded yet.</p>}
      {sessions.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-xs">
            <thead><tr className="border-b border-slate-100 text-left text-slate-500"><th className="px-4 py-3">Staff</th><th className="px-4 py-3">Login time</th><th className="px-4 py-3">Logout time</th><th className="px-4 py-3">Duration</th><th className="px-4 py-3">Device</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {sessions.map((session, index) => (
                <tr key={`${session.staffId}-${session.loginAt ?? session.logoutAt}-${index}`}>
                  <td className="px-4 py-2.5 font-semibold text-slate-800">{session.staffName}</td>
                  <td className="px-4 py-2.5 text-slate-700">{formatTime(session.loginAt)}</td>
                  <td className="px-4 py-2.5 text-slate-700">{session.logoutAt ? formatTime(session.logoutAt) : <span className="text-slate-400">—</span>}</td>
                  <td className="px-4 py-2.5 text-slate-600">{sessionDuration(session) ?? '—'}</td>
                  <td className="px-4 py-2.5 text-slate-500">{session.device ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function formatTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}
