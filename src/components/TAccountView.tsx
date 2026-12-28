import type { ReactNode } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { BRAND } from '../config/brand.ts'
import type { TAccount, TAccountRow } from '../lib/tAccount'
import { formatAmount } from '../types'
import type { Currency } from '../types'

export type AccountView = 'list' | 't'

/** The list / T account choice: one for every account, remembered on this device. */
export const useAccountView = create<{ view: AccountView; setView: (view: AccountView) => void }>()(persist(
  set => ({ view: 'list', setView: view => set({ view }) }),
  { name: `${BRAND.storagePrefix}-account-view` },
))

export function AccountViewSwitch({ view, onChange }: { view: AccountView; onChange: (view: AccountView) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="How to show the account">
      {([['list', 'List'], ['t', 'T account (Dr / Cr)']] as const).map(([id, label]) => (
        <button key={id} type="button" aria-pressed={view === id} onClick={() => onChange(id)}
          className={`min-h-10 rounded-md px-3 text-xs font-semibold ${view === id ? 'bg-navy-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{label}</button>
      ))}
    </div>
  )
}

interface Props {
  /** The account's name; mark a customer's with translate="no". */
  name: ReactNode
  currency: Currency
  account: TAccount
  /** Forms for typing an entry, shown under each side. */
  debitEntry?: ReactNode
  creditEntry?: ReactNode
}

/** One account as a T: Dr on the left, Cr on the right, both adding up to the same total. */
export default function TAccountView({ name, currency, account, debitEntry, creditEntry }: Props) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200" data-testid={`t-account-${currency}`}>
      <div className="flex items-center justify-between gap-3 border-b-2 border-slate-800 px-4 py-2.5 text-sm font-bold text-slate-900">
        <span>Dr</span>
        <span className="min-w-0 truncate text-center"><span>{name}</span> <span className="font-semibold text-slate-500">({currency})</span></span>
        <span>Cr</span>
      </div>
      <div className="grid md:grid-cols-2">
        <Side side="Dr" rows={account.debit} total={account.total} currency={currency} broughtDown={account.closing > 0 ? account.closing : 0} entry={debitEntry} />
        <Side side="Cr" rows={account.credit} total={account.total} currency={currency} broughtDown={account.closing < 0 ? -account.closing : 0} entry={creditEntry} />
      </div>
    </div>
  )
}

function Side({ side, rows, total, currency, broughtDown, entry }: { side: 'Dr' | 'Cr'; rows: TAccountRow[]; total: number; currency: Currency; broughtDown: number; entry?: ReactNode }) {
  return (
    <section className={`flex min-w-0 flex-col ${side === 'Dr' ? 'border-b-2 border-slate-800 md:border-b-0 md:border-r-2' : ''}`} aria-label={side === 'Dr' ? 'Debit side' : 'Credit side'}>
      <div className="bg-slate-50 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500 md:hidden">{side === 'Dr' ? 'Debit side' : 'Credit side'}</div>
      <ul className="flex-1 divide-y divide-slate-100">
        {rows.map(row => (
          <li key={row.key} className={`flex items-start gap-3 px-4 py-2 text-sm ${row.kind === 'entry' ? '' : 'font-semibold text-slate-600'}`}>
            <span className="w-[5.25rem] shrink-0 text-xs leading-5 tabular text-slate-500">{row.date}</span>
            <span className="min-w-0 flex-1">
              <span className="block break-words">{row.details}</span>
              {row.reference && <span className="block break-all font-mono text-[11px] text-slate-500">{row.reference}</span>}
            </span>
            <span className="shrink-0 tabular">{formatAmount(row.amount, currency)}</span>
          </li>
        ))}
        {!rows.length && <li className="px-4 py-3 text-sm text-slate-400">Nothing on this side.</li>}
      </ul>
      {entry && <div className="border-t border-slate-100 px-4 py-3 print:hidden">{entry}</div>}
      <div className="flex justify-between gap-3 border-y border-slate-800 px-4 py-2 text-sm font-bold text-slate-900">
        <span>Total</span><span className="tabular">{formatAmount(total, currency)}</span>
      </div>
      <div className="flex min-h-10 justify-between gap-3 px-4 py-2 text-sm font-bold text-navy-700">
        {broughtDown > 0 && <><span>Balance b/d</span><span className="tabular">{formatAmount(broughtDown, currency)}</span></>}
      </div>
    </section>
  )
}
