import { useEffect, useMemo, useState } from 'react'
import type { Screen } from '../App'
import BookAccountLedger from '../components/BookAccountLedger'
import CustomerLedger from '../components/CustomerLedger'
import PDFViewer from '../components/PDFViewer'
import PageHeader from '../components/PageHeader'
import Pager, { usePaged } from '../components/Pager'
import QuickDates from '../components/QuickDates'
import ShareDocumentDialog from '../components/ShareDocumentDialog'
import { AccountViewSwitch, useAccountView } from '../components/TAccountView'
import { BRAND } from '../config/brand.ts'
import { customerAccountSummary } from '../lib/customerAccount'
import { currencyLedgers, ledgerEntriesByCustomer } from '../lib/customerLedger'
import { downloadBlob } from '../lib/documentBundle'
import type { ShareableDocument } from '../lib/documentShare'
import { bookAccounts, formatSide, type BookAccount } from '../lib/tAccount'
import { useLocalStorage } from '../lib/useLocalStorage'
import { useAccountingStore } from '../store/useAccountingStore'
import { useAppStore } from '../store/useAppStore'
import { canUser, useAuthStore } from '../store/useAuthStore'
import { useRatesStore } from '../store/useRatesStore'
import { formatAmount } from '../types'
import type { Currency, Customer, JournalEntry } from '../types'

type Tab = 'customers' | 'company'

/** Every account in one place: customers, and the company's own (Cash, Bank, expenses…). */
export default function Accounts({ onNavigate }: { onNavigate: (screen: Screen, id?: string) => void }) {
  const currentUser = useAuthStore(state => state.currentUser)
  const { available, accounts, journalEntries, journalLines, loadAccounting } = useAccountingStore()
  const { customers, shipments, payments, extraCharges, settings } = useAppStore()
  const exchangeRates = useRatesStore(state => state.exchangeRates)
  // The database lets only Admins and Managers read the company's books.
  const canSeeBooks = available && (currentUser?.role === 'Admin' || currentUser?.role === 'Manager') && canUser(currentUser, 'reports')
  const [tab, setTab] = useState<Tab>('customers')
  const [query, setQuery] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [accountId, setAccountId] = useState('')
  const [currency, setCurrency] = useLocalStorage<Currency>(`${BRAND.storagePrefix}-books-currency`, settings.defaultCurrency)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const { view, setView } = useAccountView()

  // Payments and invoices made on other screens since sign-in also move the books.
  useEffect(() => { loadAccounting().catch(error => console.error('[Accounts] books could not be loaded:', error)) }, [loadAccounting])

  const entries = useMemo(() => ledgerEntriesByCustomer(shipments, payments, extraCharges), [shipments, payments, extraCharges])
  const customer = customers.find(candidate => candidate.id === customerId)
  const search = query.trim().toLowerCase()
  const customerRows = useMemo(() => customers
    .filter(candidate => !search || [candidate.name, candidate.company, candidate.customerCode, candidate.phone].some(value => value?.toLowerCase().includes(search)))
    .map(candidate => ({ customer: candidate, name: candidate.company || candidate.name, ledgers: currencyLedgers(entries.get(candidate.id) ?? []) }))
    .sort((a, b) => a.name.localeCompare(b.name)), [customers, entries, search])
  const paged = usePaged(customerRows, search)

  /** The customer an invoice, charge or payment entry belongs to. */
  const customerOf = useMemo(() => {
    const names = new Map(customers.map(row => [row.id, row.company || row.name]))
    const byShipment = new Map(shipments.map(shipment => [shipment.id, names.get(shipment.customerId)]))
    const shipmentOf = new Map([...payments.map(payment => [payment.id, payment.shipmentId] as const), ...extraCharges.map(charge => [charge.id, charge.shipmentId] as const)])
    const payer = new Map(payments.filter(payment => payment.customerId).map(payment => [payment.id, names.get(payment.customerId!)]))
    return (entry: JournalEntry) => payer.get(entry.referenceId) ?? byShipment.get(shipmentOf.get(entry.referenceId) ?? entry.referenceId)
  }, [customers, shipments, payments, extraCharges])
  const books = useMemo(() => canSeeBooks
    ? bookAccounts({ accounts, entries: journalEntries, lines: journalLines }, { currency, exchangeRates, policy: settings.exchangeRatePolicy }, { from, to }, customerOf)
    : new Map<string, BookAccount>(), [canSeeBooks, accounts, journalEntries, journalLines, currency, exchangeRates, settings.exchangeRatePolicy, from, to, customerOf])
  const account = accounts.find(candidate => candidate.id === accountId)
  const book = account && books.get(account.id)
  const accountRows = accounts.filter(candidate => (candidate.active || books.get(candidate.id)?.closing) && (!search || candidate.name.toLowerCase().includes(search) || candidate.code.includes(search)))
  const missing = [...new Set([...books.values()].flatMap(item => item.missingRateDates))].sort()

  const th = 'px-4 py-2.5 text-[10px] font-bold uppercase tracking-wide text-slate-500'
  const back = (onClick: () => void) => <button type="button" onClick={onClick} className="secondary-button min-h-10 text-xs">← All accounts</button>

  if (customer) return (
    <div className="app-page">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">{back(() => setCustomerId(''))}<h1 className="truncate text-lg font-bold text-slate-900" translate="no">{customer.company || customer.name}</h1></div>
        <button type="button" onClick={() => onNavigate('customer-detail', customer.id)} className="secondary-button min-h-10 text-xs">Customer Profile</button>
      </div>
      <CustomerAccount key={customer.id} customer={customer} />
    </div>
  )

  return (
    <div className="app-page">
      <PageHeader title="Accounts (Dr / Cr)" description="Open an account to see it as a list or as a T account, and to enter Dr or Cr directly." />
      {!account && <div className="mb-4 flex flex-wrap items-center gap-3">
        {canSeeBooks && <div className="flex gap-1" role="group" aria-label="Kind of account">
          {([['customers', 'Customers'], ['company', 'Company accounts']] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={() => { setTab(id); setQuery('') }} className={`min-h-11 rounded-xl px-3.5 text-sm font-semibold ${tab === id ? 'bg-navy-900 text-white' : 'text-slate-500 hover:bg-slate-100'}`}>{label}</button>
          ))}
        </div>}
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search accounts…" aria-label="Search accounts" className="form-input max-w-sm" />
      </div>}

      {canSeeBooks && tab === 'company' && (
        <div className="mb-4 space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-end gap-3">
            {account && back(() => setAccountId(''))}
            <label className="text-xs font-medium text-slate-500">From date<input type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} className="form-input mt-1" /></label>
            <label className="text-xs font-medium text-slate-500">To date<input type="date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} className="form-input mt-1" /></label>
            <label className="text-xs font-medium text-slate-500">Currency<select value={currency} onChange={event => setCurrency(event.target.value as Currency)} className="form-input mt-1">{(['TZS', 'USD', 'AED'] as Currency[]).map(option => <option key={option}>{option}</option>)}</select></label>
            {account && <div className="sm:ml-auto"><AccountViewSwitch view={view} onChange={setView} /></div>}
          </div>
          <QuickDates from={from} to={to} onChange={(nextFrom, nextTo) => { setFrom(nextFrom); setTo(nextTo) }} />
          {missing.length > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{`Entries on ${missing.slice(0, 5).join(', ')} are left out because there is no ${currency} exchange rate for those dates. Add it in Settings.`}</p>}
        </div>
      )}

      {tab === 'company' && canSeeBooks ? (
        account && book ? (
          <section className="data-surface p-4" data-testid="book-account">
            <h2 className="mb-3 font-bold text-slate-900"><span>{account.name}</span> <span className="font-mono text-xs font-semibold text-slate-500">{account.code}</span></h2>
            {/* A different account or currency starts with empty entry forms. */}
            <BookAccountLedger key={`${account.id}-${currency}`} account={account} book={book} currency={currency} from={from} to={to} view={view} />
          </section>
        ) : (
          <section className="data-surface overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead><tr className="border-b bg-slate-50"><th className={`${th} text-left`}>Account</th><th className={`${th} text-right`}>Dr</th><th className={`${th} text-right`}>Cr</th><th className={`${th} text-right`}>Balance</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {accountRows.map(row => {
                  const own = books.get(row.id)
                  return (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="px-4 py-1"><button type="button" onClick={() => setAccountId(row.id)} className="min-h-11 text-left font-semibold text-navy-700 hover:underline"><span className="mr-2 font-mono text-xs text-slate-500">{row.code}</span><span>{row.name}</span></button></td>
                      <td className="px-4 py-1 text-right tabular">{formatAmount(own?.debit ?? 0, currency)}</td>
                      <td className="px-4 py-1 text-right tabular">{formatAmount(own?.credit ?? 0, currency)}</td>
                      <td className="px-4 py-1 text-right font-semibold tabular">{formatSide(own?.closing ?? 0, currency)}</td>
                    </tr>
                  )
                })}
                {!accountRows.length && <tr><td colSpan={4} className="py-10 text-center text-slate-400">No records for this selection.</td></tr>}
              </tbody>
            </table>
          </section>
        )
      ) : (
        <section className="data-surface overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead><tr className="border-b bg-slate-50"><th className={`${th} text-left`}>Customer</th><th className={`${th} text-right`}>Dr</th><th className={`${th} text-right`}>Cr</th><th className={`${th} text-right`}>Balance</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {paged.visible.map(({ customer: row, name, ledgers }) => (
                <tr key={row.id} className="align-top hover:bg-slate-50">
                  <td className="px-4 py-1"><button type="button" onClick={() => setCustomerId(row.id)} className="min-h-11 text-left font-semibold text-navy-700 hover:underline" translate="no">{name}{row.customerCode && <span className="ml-2 font-mono text-xs text-slate-500">{row.customerCode}</span>}</button></td>
                  <td className="px-4 py-3 text-right tabular">{ledgers.map(ledger => <div key={ledger.currency}>{formatAmount(ledger.invoiced + ledger.charges, ledger.currency)}</div>)}</td>
                  <td className="px-4 py-3 text-right tabular">{ledgers.map(ledger => <div key={ledger.currency}>{formatAmount(ledger.paid, ledger.currency)}</div>)}</td>
                  <td className="px-4 py-3 text-right font-semibold tabular">{ledgers.length ? ledgers.map(ledger => <div key={ledger.currency}>{formatSide(ledger.closing, ledger.currency)}</div>) : '—'}</td>
                </tr>
              ))}
              {!customerRows.length && <tr><td colSpan={4} className="py-10 text-center text-slate-400">No records for this selection.</td></tr>}
            </tbody>
          </table>
          <Pager {...paged} />
        </section>
      )}
    </div>
  )
}

/** A customer's ledger with everything it needs to open and share the statement. */
function CustomerAccount({ customer }: { customer: Customer }) {
  const { shipments, payments, extraCharges, settings } = useAppStore()
  const currentUser = useAuthStore(state => state.currentUser)
  const [viewer, setViewer] = useState<{ url: string; title: string; download: () => void } | null>(null)
  const [share, setShare] = useState<ShareableDocument | null>(null)
  const summary = useMemo(() => customerAccountSummary(customer.id, shipments, payments, extraCharges), [customer.id, shipments, payments, extraCharges])
  const entries = useMemo(() => ledgerEntriesByCustomer(summary.rows.map(row => row.shipment), payments, extraCharges).get(customer.id) ?? [], [summary.rows, payments, extraCharges, customer.id])

  return (
    <section className="data-surface">
      <CustomerLedger customer={customer} entries={entries} rows={summary.rows} settings={settings} canExport={canUser(currentUser, 'reports.export_csv')}
        onShowPdf={(blob, title, fileName) => setViewer({ url: URL.createObjectURL(blob), title, download: () => downloadBlob(blob, fileName) })} onShare={setShare} />
      {viewer && <PDFViewer url={viewer.url} title={viewer.title} onClose={() => { URL.revokeObjectURL(viewer.url); setViewer(null) }} onDownload={viewer.download} />}
      {share && <ShareDocumentDialog open documents={[share]} onClose={() => setShare(null)} />}
    </section>
  )
}
