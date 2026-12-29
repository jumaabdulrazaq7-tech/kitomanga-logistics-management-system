import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import PageHeader from '../components/PageHeader'
import { getBusinessTimeZone } from '../lib/businessDate'
import { supabase } from '../lib/supabase'
import { useAuthStore } from '../store/useAuthStore'

interface Grant { client: { id: string; name: string }; granted_at: string }
interface Entry { request_id: string; staff_name: string; tool: string; summary: string; created_at: string }

const CONNECTORS_PAGE = 'https://claude.ai/customize/connectors'
const TOOL_LABELS: Record<string, string> = {
  add_customer: 'Customer added', update_customer: 'Customer edited', create_shipment: 'Shipment created', add_invoice_charges: 'Charges added to invoice',
  record_payment: 'Payment recorded', record_expense: 'Expense recorded', post_account_entry: 'Account entry posted',
  update_shipment_status: 'Status changed', set_exchange_rate: 'Exchange rate set',
}
const EXAMPLES = [
  'Juma amelipa TZS 500,000 kwa M-Pesa leo. Rekodi malipo yake.',
  'Andika matumizi: mafuta ya gari TZS 80,000, cash.',
  'Nani bado anadaiwa, na ni kiasi gani?',
]

export default function ClaudeAccess() {
  const user = useAuthStore(state => state.currentUser)
  const allowed = user?.role === 'Admin' || user?.role === 'Manager'
  const [grants, setGrants] = useState<Grant[]>([])
  const [entries, setEntries] = useState<Entry[]>([])
  const [busy, setBusy] = useState(false)
  const url = `${import.meta.env.VITE_SUPABASE_URL ?? ''}/functions/v1/claude-mcp`
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: getBusinessTimeZone(), year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })

  async function load() {
    const [connected, saved] = await Promise.all([
      supabase.auth.oauth.listGrants(),
      supabase.from('claude_entries').select('request_id,staff_name,tool,summary,created_at').order('created_at', { ascending: false }).limit(50),
    ])
    // Until the OAuth server is switched on there is simply nothing connected.
    setGrants((connected.data ?? []) as Grant[])
    setEntries((saved.data ?? []) as Entry[])
  }
  useEffect(() => { if (allowed) void load().catch(() => {}) }, [allowed])

  async function disconnect(clientId: string) {
    setBusy(true)
    const { error } = await supabase.auth.oauth.revokeGrant({ clientId })
    setBusy(false)
    if (error) toast.error('Claude could not be disconnected. Try again.')
    else { toast.success('Claude is disconnected.'); await load() }
  }

  if (!allowed) {
    return <div className="app-page"><div className="rounded-2xl border border-red-200 bg-red-50 p-6"><h2 className="font-bold text-red-900">Access restricted</h2><p className="mt-2 text-sm text-red-800">Only Admins and Managers can connect Claude.</p></div></div>
  }

  return (
    <div className="app-page space-y-5">
      <PageHeader title="Work with Claude" description="Tell Claude what to enter, in Kiswahili or English, and it saves it here under your name" />

      <section className="premium-card p-5">
        <h2 className="font-bold text-slate-900">Connect Claude</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-slate-700">
          <li><span>Copy this address:</span>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code translate="no" className="min-w-0 flex-1 break-all rounded-lg bg-slate-50 p-3 text-xs">{url}</code>
              <button type="button" className="secondary-button min-h-10" onClick={() => { void navigator.clipboard.writeText(url).then(() => toast.success('Address copied.'), () => toast.error('Copy failed. Select the address and copy it.')) }}>Copy</button>
            </div>
          </li>
          <li><a href={CONNECTORS_PAGE} target="_blank" rel="noreferrer" className="font-semibold text-navy-700 hover:underline">Open Connectors in Claude</a></li>
          <li>Choose Add custom connector, name it Kitomanga and paste the address. If it asks about the OAuth client, choose Register automatically.</li>
          <li>Press Connect, sign in here and choose Allow.</li>
        </ol>
        <h3 className="mt-5 text-sm font-semibold text-slate-900">Then write to Claude, for example:</h3>
        <ul translate="no" className="mt-2 space-y-1.5 text-sm text-slate-600">{EXAMPLES.map(example => <li key={example} className="rounded-lg bg-slate-50 px-3 py-2">“{example}”</li>)}</ul>
        <p className="mt-3 text-xs text-slate-500">Claude shows you each entry before saving it. Deleting, voiding and refunding stay in the app only.</p>
      </section>

      <section className="premium-card p-5">
        <h2 className="font-bold text-slate-900">Your connections</h2>
        {grants.length === 0 && <p className="mt-2 text-sm text-slate-500">Claude is not connected to your account.</p>}
        {grants.map(grant => (
          <div key={grant.client.id} className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <div><strong translate="no">{grant.client.name}</strong><div className="text-xs text-slate-500">{time.format(new Date(grant.granted_at))}</div></div>
            <button type="button" disabled={busy} onClick={() => void disconnect(grant.client.id)} className="min-h-10 rounded-lg border border-red-200 px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">Disconnect</button>
          </div>
        ))}
      </section>

      <section className="premium-card p-5">
        <h2 className="font-bold text-slate-900">Entries made through Claude</h2>
        {entries.length === 0 && <p className="mt-2 text-sm text-slate-500">Nothing yet.</p>}
        <ul className="divide-y divide-slate-100">
          {entries.map(entry => (
            <li key={entry.request_id} className="py-3 text-sm">
              <div className="flex flex-wrap justify-between gap-x-4"><strong>{TOOL_LABELS[entry.tool] ?? entry.tool}</strong><span className="text-xs text-slate-500"><span translate="no">{entry.staff_name}</span> · <time dateTime={entry.created_at}>{time.format(new Date(entry.created_at))}</time></span></div>
              <p translate="no" className="mt-1 whitespace-pre-line break-words text-xs text-slate-600">{entry.summary}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
