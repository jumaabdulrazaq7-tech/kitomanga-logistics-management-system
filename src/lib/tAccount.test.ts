import test from 'node:test'
import assert from 'node:assert/strict'
import type { AccountingAccount, JournalEntry, JournalLine } from '../types'
import { cashFlow } from './accounting.ts'
import { bookAccounts, formatSide, tAccount } from './tAccount.ts'

const line = (key: string, date: string, debit: number, credit: number) => ({ key, date, reference: key, details: key, debit, credit })

test('two shipments of 2,000,000 with 200,000 paid carry 1,800,000 down', () => {
  const account = tAccount([line('INV-1', '2026-12-01', 1200000, 0), line('INV-2', '2026-12-05', 800000, 0), line('RCP-1', '2026-12-10', 0, 200000)])
  assert.deepEqual(account.debit.map(row => row.amount), [1200000, 800000])
  assert.deepEqual(account.credit.map(row => [row.kind, row.amount]), [['entry', 200000], ['closing', 1800000]])
  assert.equal(account.total, 2000000)
  assert.equal(formatSide(account.closing, 'TZS'), 'TZS 1,800,000 Dr')
})

test('the balance sits on the right side when an account opens or ends in credit, or is settled', () => {
  const credit = tAccount([line('a', '2026-12-02', 40, 0)], -100, '2026-12-01')
  assert.deepEqual(credit.credit.map(row => [row.kind, row.amount]), [['opening', 100]])
  assert.deepEqual(credit.debit.map(row => [row.kind, row.amount]), [['entry', 40], ['closing', 60]])
  assert.equal(formatSide(credit.closing, 'USD'), '$ 60.00 Cr')
  const settled = tAccount([line('a', '2026-12-02', 0.3, 0), line('b', '2026-12-02', 0, 0.1), line('c', '2026-12-02', 0, 0.2)])
  assert.deepEqual([settled.debit.length, settled.credit.length, settled.closing], [1, 2, 0])
})

const account = (id: string, code: string, accountType: string) => ({ id, code, name: id, accountType, active: true }) as AccountingAccount
const entry = (id: string, entryDate: string, currency: string, extra: Partial<JournalEntry> = {}) => ({ id, entryNumber: id, entryDate, currency, description: id, referenceType: 'MANUAL', status: 'POSTED', ...extra }) as JournalEntry
const pair = (entryId: string, debitId: string, creditId: string, usd: number, original: number): JournalLine[] => [
  { id: `${entryId}-d`, journalEntryId: entryId, accountId: debitId, debit: usd, credit: 0, originalDebit: original, originalCredit: 0 },
  { id: `${entryId}-c`, journalEntryId: entryId, accountId: creditId, debit: 0, credit: usd, originalDebit: 0, originalCredit: original },
]
const dataset = {
  accounts: [account('Bank', '1010', 'ASSET'), account('Capital', '3000', 'EQUITY'), account('Fuel', '5030', 'EXPENSE')],
  entries: [entry('E1', '2026-12-01', 'TZS'), entry('E2', '2026-12-10', 'USD'), entry('E3', '2026-12-11', 'USD', { status: 'VOIDED' })],
  lines: [...pair('E1', 'Bank', 'Capital', 192.31, 500000), ...pair('E2', 'Bank', 'Fuel', 10, 10), ...pair('E3', 'Bank', 'Capital', 99, 99)],
}
const rates = [{ id: 'r', rateDate: '2026-12-01', baseCurrency: 'USD', usdToTzs: 2600, usdToAed: 3.67 }] as never

test('company accounts keep the amount typed, convert the rest and name the other side', () => {
  const books = bookAccounts(dataset, { currency: 'TZS', exchangeRates: rates, policy: 'LATEST_APPROVED' })
  assert.deepEqual(books.get('Bank')!.lines.map(row => [row.reference, row.contra, row.debit, row.balance]), [['E1', 'Capital', 500000, 500000], ['E2', 'Fuel', 26000, 526000]])
  assert.equal(books.get('Capital')!.closing, -500000)
  const period = bookAccounts(dataset, { currency: 'TZS', exchangeRates: rates, policy: 'LATEST_APPROVED' }, { from: '2026-12-05' }).get('Bank')!
  assert.deepEqual([period.opening, period.debit, period.closing], [500000, 26000, 526000])
  const noRates = bookAccounts(dataset, { currency: 'TZS', exchangeRates: [], policy: 'LATEST_APPROVED' }).get('Bank')!
  assert.deepEqual([noRates.closing, noRates.missingRateDates], [500000, ['2026-12-10']])
})

test('money from a customer is listed under their name, not Accounts Receivable', () => {
  const paid = {
    accounts: [account('Cash', '1000', 'ASSET'), account('Accounts Receivable', '1100', 'ASSET')],
    entries: [entry('E1', '2026-12-01', 'USD', { referenceType: 'PAYMENT', referenceId: 'p1' })], lines: pair('E1', 'Cash', 'Accounts Receivable', 5, 5),
  }
  const money = { currency: 'USD' as const, exchangeRates: [], policy: 'LATEST_APPROVED' as const }
  assert.equal(bookAccounts(paid, money, {}, row => row.referenceId === 'p1' ? 'JUMA' : undefined).get('Cash')!.lines[0].contra, 'JUMA')
  assert.equal(bookAccounts(paid, money).get('Cash')!.lines[0].contra, 'Accounts Receivable')
})

test('direct entries reach operating cash only when they are income or expenses', () => {
  const flow = cashFlow(dataset as Parameters<typeof cashFlow>[0])
  assert.deepEqual([flow.otherIncome, flow.expensePayments, flow.netOperatingCash], [0, -10, 10])
})
