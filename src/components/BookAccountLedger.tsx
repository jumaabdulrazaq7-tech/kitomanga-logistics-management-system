import { useState } from 'react'
import toast from 'react-hot-toast'
import { CUSTOMERS_ACCOUNT_CODE, formatSide, tAccount, type BookAccount } from '../lib/tAccount'
import { useAccountingStore } from '../store/useAccountingStore'
import { formatAmount } from '../types'
import type { AccountingAccount, Currency } from '../types'
import AccountEntryForm, { type AccountEntryValues } from './AccountEntryForm'
import ReportTable from './ReportTable'
import TAccountView, { type AccountView } from './TAccountView'

interface Props {
  account: AccountingAccount
  book: BookAccount
  currency: Currency
  from: string
  to: string
  view: AccountView
}

/** One of the company's own accounts (Cash, Bank, an expense…) as a list or a T account. */
export default function BookAccountLedger({ account, book, currency, from, to, view }: Props) {
  const amount = (value: number) => value ? formatAmount(value, currency) : ''
  if (view === 'list') {
    const rows = book.lines.map(line => [line.date, line.reference, line.details, line.contra, amount(line.debit), amount(line.credit), formatSide(line.balance, currency)])
    if (from) rows.unshift([from, '', 'Balance brought forward', '', '', '', formatSide(book.opening, currency)])
    rows.push(['', '', 'Closing balance', '', amount(book.debit), amount(book.credit), formatSide(book.closing, currency)])
    return <ReportTable section={{ headers: ['Date', 'Entry', 'Details', 'Other account', 'Debit', 'Credit', 'Balance'], rows, numeric: [4, 5, 6], totalRows: [rows.length - 1] }} />
  }
  const lines = book.lines.map(line => ({ ...line, details: line.contra || line.details, reference: line.contra && line.details ? `${line.details} · ${line.reference}` : line.reference }))
  const direct = account.active && account.allowManualPosting
  return (
    <div className="space-y-3">
      <TAccountView name={account.name} currency={currency} account={tAccount(lines, book.opening, from, to)}
        debitEntry={direct && <BookEntry side="Dr" account={account} currency={currency} />}
        creditEntry={direct && <BookEntry side="Cr" account={account} currency={currency} />} />
      <p className="text-xs text-slate-500">{direct
        ? 'Typed something wrong? Void the entry in Financial Reports → Journal Entries, then post it again.'
        : account.code === CUSTOMERS_ACCOUNT_CODE
          ? "This is the total of all customers. To enter a payment or charge, open the customer's own account."
          : 'This account is filled by invoices and other records, so entries are not typed here.'}</p>
    </div>
  )
}

function BookEntry({ side, account, currency }: { side: 'Dr' | 'Cr'; account: AccountingAccount; currency: Currency }) {
  const { accounts, postAccountEntry } = useAccountingStore()
  const [otherCode, setOtherCode] = useState('')
  const options = accounts.filter(candidate => candidate.active && candidate.allowManualPosting && candidate.id !== account.id)
  const other = options.find(candidate => candidate.code === otherCode)

  async function save({ date, details, amount, idempotencyKey }: AccountEntryValues) {
    const entry = await postAccountEntry({
      debitAccountCode: side === 'Dr' ? account.code : otherCode,
      creditAccountCode: side === 'Dr' ? otherCode : account.code,
      amount, currency, date, description: details, idempotencyKey,
    })
    toast.success(`Entry ${entry.entryNumber} posted on both accounts.`)
    setOtherCode('')
  }

  return (
    <AccountEntryForm side={side} openLabel={side === 'Dr' ? '+ Enter on Dr side' : '+ Enter on Cr side'} currency={currency}
      detailsRequired detailsPlaceholder="What the entry is for"
      debitName={side === 'Dr' ? account.name : other?.name} creditName={side === 'Cr' ? account.name : other?.name}
      check={() => other ? '' : 'Choose the account on the other side.'} onSave={save}>
      <label className="block text-xs font-medium text-slate-500">{side === 'Dr' ? 'Account to credit' : 'Account to debit'}<select value={otherCode} onChange={event => setOtherCode(event.target.value)} className="form-input mt-1">
        <option value="">Choose account…</option>
        {options.map(option => <option key={option.id} value={option.code}>{option.name}</option>)}
      </select></label>
    </AccountEntryForm>
  )
}
