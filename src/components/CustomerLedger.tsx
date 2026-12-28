import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import type { CustomerShipmentRow } from '../lib/customerAccount'
import { businessToday } from '../lib/businessDate'
import { downloadCsvText } from '../lib/csv'
import { currencyLedgers, formatBalance, ledgerSections, type LedgerEntry } from '../lib/customerLedger'
import type { ShareableDocument } from '../lib/documentShare'
import { reportFileName, sectionsToCsv } from '../lib/reportSection'
import { consolidatedStatementDocument } from '../lib/shareableDocuments'
import { tAccount } from '../lib/tAccount'
import { canUser, useAuthStore } from '../store/useAuthStore'
import { formatAmount } from '../types'
import type { CompanySettings, Customer } from '../types'
import { CustomerChargeEntry, CustomerPaymentEntry } from './CustomerEntryForms'
import QuickDates from './QuickDates'
import ReportTable from './ReportTable'
import { ShareIcon } from './ShareDocumentDialog'
import TAccountView, { AccountViewSwitch, useAccountView } from './TAccountView'

interface Props {
  customer: Customer
  /** The customer's whole ledger, oldest first. */
  entries: LedgerEntry[]
  /** The customer's shipment rows from customerAccountSummary(). */
  rows: CustomerShipmentRow[]
  settings: CompanySettings
  canExport: boolean
  onShowPdf: (blob: Blob, title: string, fileName: string) => void
  onShare: (document: ShareableDocument) => void
}

/**
 * A customer's ledger for any period, and the consolidated statement made from
 * it. Shown as a list, or as a T account where entries can be typed.
 */
export default function CustomerLedger({ customer, entries, rows, settings, canExport, onShowPdf, onShare }: Props) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const { view, setView } = useAccountView()
  const currentUser = useAuthStore(state => state.currentUser)
  const canPay = canUser(currentUser, 'payment.record')
  const canCharge = (currentUser?.role === 'Admin' || currentUser?.role === 'Manager') && canUser(currentUser, 'extra_charges')
  const ledgers = useMemo(() => currencyLedgers(entries, { from, to }), [entries, from, to])
  const sections = useMemo(() => ledgerSections(ledgers, from), [ledgers, from])
  const statement = () => consolidatedStatementDocument(customer, entries, { from, to }, settings, businessToday())

  async function openStatement() {
    setBusy(true)
    try {
      const document = statement()
      onShowPdf(await document.build(), document.title, document.fileName)
    } catch (error) {
      console.error('[CustomerLedger] statement failed:', error)
      toast.error('The statement could not be created.')
    } finally { setBusy(false) }
  }

  function exportCsv() {
    downloadCsvText(reportFileName(`Ledger ${customer.customerCode || customer.name}`, businessToday()), sectionsToCsv(ledgerSections(ledgers, from, true)))
  }

  return (
    <div data-testid="customer-ledger">
      <div className="space-y-3 border-b border-slate-100 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-medium text-slate-500">From date<input type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} className="form-input mt-1" /></label>
          <label className="text-xs font-medium text-slate-500">To date<input type="date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} className="form-input mt-1" /></label>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            {canExport && <button type="button" onClick={exportCsv} disabled={!ledgers.length} className="secondary-button min-h-11 text-xs disabled:opacity-50">Export Excel (CSV)</button>}
            <button type="button" onClick={() => onShare(statement())} disabled={!ledgers.length} className="secondary-button inline-flex min-h-11 items-center gap-1.5 text-xs disabled:opacity-50"><ShareIcon /> WhatsApp / Email</button>
            <button type="button" onClick={() => void openStatement()} disabled={busy || !ledgers.length} className="primary-button min-h-11 text-xs disabled:opacity-50">{busy ? 'Preparing…' : 'Consolidated statement (PDF)'}</button>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <QuickDates from={from} to={to} onChange={(nextFrom, nextTo) => { setFrom(nextFrom); setTo(nextTo) }} />
          <AccountViewSwitch view={view} onChange={setView} />
        </div>
      </div>

      {!ledgers.length && <p className="px-4 py-12 text-center text-sm text-slate-400">No records for this selection.</p>}
      {ledgers.map((ledger, index) => (
        <div key={ledger.currency} className="border-b border-slate-100 p-4 last:border-b-0">
          <dl className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Figure label="Opening balance" value={formatBalance(ledger.opening, ledger.currency)} />
            <Figure label="Invoices" value={formatAmount(ledger.invoiced, ledger.currency)} />
            <Figure label="Extra Charges" value={formatAmount(ledger.charges, ledger.currency)} />
            <Figure label="Paid" value={formatAmount(ledger.paid, ledger.currency)} />
            <Figure label="Closing balance" value={formatBalance(ledger.closing, ledger.currency)} strong />
          </dl>
          {view === 'list' ? <ReportTable section={sections[index]} /> : (
            <TAccountView name={<span translate="no">{customer.company || customer.name}</span>} currency={ledger.currency}
              account={tAccount(ledger.entries.map((entry, row) => ({ ...entry, key: `${entry.kind}-${entry.reference}-${row}`, details: entry.description })), ledger.opening, from, to)}
              debitEntry={canCharge && <CustomerChargeEntry customer={customer} currency={ledger.currency} rows={rows} />}
              creditEntry={canPay && <CustomerPaymentEntry customer={customer} currency={ledger.currency} rows={rows} />} />
          )}
        </div>
      ))}
    </div>
  )
}

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${strong ? 'border-navy-200 bg-navy-50' : 'border-slate-200'}`}>
      <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-1 text-sm font-bold tabular text-slate-900">{value}</dd>
    </div>
  )
}
