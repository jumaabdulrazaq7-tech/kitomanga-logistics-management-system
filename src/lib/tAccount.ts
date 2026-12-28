// Accounts seen the bookkeeping way: a Dr side, a Cr side and the balance
// carried down (a "T account"). Used for customers and for the company's books.
import type { Currency, ExchangeRate, ExchangeRatePolicy, JournalEntry } from '../types'
import { formatAmount } from '../types/index.ts'
import { convertFromUsdBase, type AccountingDataset } from './accounting.ts'

/** One line of an account: an amount on its Dr or its Cr side. */
export interface AccountLine {
  key: string
  date: string
  reference: string
  details: string
  debit: number
  credit: number
}

export interface TAccountRow { key: string; kind: 'opening' | 'entry' | 'closing'; date: string; reference: string; details: string; amount: number }

export interface TAccount {
  debit: TAccountRow[]
  credit: TAccountRow[]
  /** Both sides add up to this once the balance is carried down. */
  total: number
  /** Positive = debit balance, negative = credit balance. */
  closing: number
}

const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100

/** Lays lines out on two sides. `opening` is the balance brought down (positive = debit). */
export function tAccount(lines: AccountLine[], opening = 0, from = '', to = ''): TAccount {
  const debit: TAccountRow[] = []
  const credit: TAccountRow[] = []
  if (opening) (opening > 0 ? debit : credit).push({ key: 'opening', kind: 'opening', date: from, reference: '', details: 'Balance b/d', amount: Math.abs(opening) })
  for (const { key, date, reference, details, ...line } of lines) {
    if (line.debit) debit.push({ key, kind: 'entry', date, reference, details, amount: line.debit })
    if (line.credit) credit.push({ key, kind: 'entry', date, reference, details, amount: line.credit })
  }
  const sum = (rows: TAccountRow[]) => money(rows.reduce((total, row) => total + row.amount, 0))
  const debitTotal = sum(debit)
  const creditTotal = sum(credit)
  const closing = money(debitTotal - creditTotal)
  if (closing) (closing > 0 ? credit : debit).push({ key: 'closing', kind: 'closing', date: to, reference: '', details: 'Balance c/d', amount: Math.abs(closing) })
  return { debit, credit, total: Math.max(debitTotal, creditTotal), closing }
}

export interface BookLine extends AccountLine {
  /** The account(s) on the other side of the entry; the customer's name when it is their balance. */
  contra: string
}

export interface BookAccount {
  opening: number
  lines: Array<BookLine & { balance: number }>
  debit: number
  credit: number
  closing: number
  /** Days left out because there is no exchange rate for them. */
  missingRateDates: string[]
}

export interface BookMoney { currency: Currency; exchangeRates: ExchangeRate[]; policy: ExchangeRatePolicy }

/** "Accounts Receivable": the sum of every customer's own account. */
export const CUSTOMERS_ACCOUNT_CODE = '1100'

/**
 * Every company account with its posted lines, in one currency. An entry made
 * in that currency keeps the exact amount typed; others are converted at the
 * rate of their own date.
 */
export function bookAccounts(dataset: AccountingDataset, { currency, exchangeRates, policy }: BookMoney, { from = '', to = '' } = {}, customerOf: (entry: JournalEntry) => string | undefined = () => undefined): Map<string, BookAccount> {
  const entries = new Map(dataset.entries.filter(entry => entry.status === 'POSTED' && (!to || entry.entryDate <= to)).map(entry => [entry.id, entry]))
  const names = new Map(dataset.accounts.map(account => [account.id, account.name]))
  const customersAccountId = dataset.accounts.find(account => account.code === CUSTOMERS_ACCOUNT_CODE)?.id
  const byEntry = new Map<string, AccountingDataset['lines']>()
  for (const line of dataset.lines) {
    if (!entries.has(line.journalEntryId)) continue
    const own = byEntry.get(line.journalEntryId)
    if (own) own.push(line)
    else byEntry.set(line.journalEntryId, [line])
  }
  const books = new Map<string, BookAccount>(dataset.accounts.map(account => [account.id, { opening: 0, lines: [], debit: 0, credit: 0, closing: 0, missingRateDates: [] }]))
  const ordered = [...entries.values()].sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.entryNumber.localeCompare(b.entryNumber))
  for (const entry of ordered) {
    const entryLines = byEntry.get(entry.id) ?? []
    for (const line of entryLines) {
      const book = books.get(line.accountId)
      if (!book) continue
      const exact = entry.currency === currency && (line.originalDebit > 0 || line.originalCredit > 0)
      const base = convertFromUsdBase(line.debit || line.credit, currency, entry.entryDate, exchangeRates, policy)
      if (!exact && !base.converted) {
        if (!book.missingRateDates.includes(entry.entryDate)) book.missingRateDates.push(entry.entryDate)
        continue
      }
      const debit = line.debit > 0 ? exact ? line.originalDebit : base.amount : 0
      const credit = line.credit > 0 ? exact ? line.originalCredit : base.amount : 0
      book.closing = money(book.closing + debit - credit)
      if (from && entry.entryDate < from) { book.opening = book.closing; continue }
      book.debit = money(book.debit + debit)
      book.credit = money(book.credit + credit)
      const otherSide = entryLines.filter(other => (other.debit > 0) !== (line.debit > 0)).map(other =>
        (other.accountId === customersAccountId && customerOf(entry)) || (names.get(other.accountId) ?? ''))
      book.lines.push({
        key: line.id, date: entry.entryDate, reference: entry.entryNumber, details: entry.description,
        contra: [...new Set(otherSide)].filter(Boolean).join(', '), debit, credit, balance: book.closing,
      })
    }
  }
  return books
}

/** A balance with its side: "TZS 1,800,000 Dr". */
export function formatSide(balance: number, currency: Currency): string {
  if (Math.abs(balance) < 0.005) return formatAmount(0, currency)
  return `${formatAmount(Math.abs(balance), currency)} ${balance > 0 ? 'Dr' : 'Cr'}`
}
