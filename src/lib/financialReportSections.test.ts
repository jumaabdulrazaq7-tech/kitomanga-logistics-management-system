import test from 'node:test'
import assert from 'node:assert/strict'
import type { AccountingAccount, Customer, PaymentRecord, Shipment } from '../types'
import { balanceSheetGroups, customerStatementSections, incomeStatementGroups, incomeStatementSections, receivableSections, type ReceivableRow } from './financialReportSections.ts'
import type { balanceSheet, incomeStatement } from './accounting.ts'

const line = (code: string, name: string, amount: number) => ({ account: { code, name } as AccountingAccount, debit: 0, credit: 0, balance: 0, amount })
const statement = {
  revenue: [line('4000', 'Air Freight', 900), line('4090', 'Other Income', 100)],
  expenses: [line('5000', 'Rent', 250)], totalRevenue: 1000, totalExpenses: 250, netProfit: 750,
} as ReturnType<typeof incomeStatement>

test('other income stays out of the operating profit', () => {
  const groups = incomeStatementGroups(statement)
  assert.deepEqual(groups.revenue.rows, [['Air Freight', 900], ['Total Revenue', 900]])
  assert.deepEqual(groups.other?.rows.at(-1), ['Total Other Income', 100])
  assert.equal(groups.operatingProfit, 650)
  assert.equal(groups.netProfit, 750)
})

test('the income statement can be downloaded with its totals in bold', () => {
  const sections = incomeStatementSections(statement, 'USD')
  assert.deepEqual(sections.map(section => section.title), ['Revenue', 'Operating Expenses', 'Other Income', 'Profit'])
  assert.deepEqual(sections[0].totalRows, [1])
  assert.deepEqual(sections[3].rows, [['Operating Profit', '$ 650.00'], ['Net Profit', '$ 750.00']])
})

test('the balance sheet ends with liabilities plus equity', () => {
  const sheet = { assets: [], liabilities: [], equityAccounts: [], currentProfit: 5, totalAssets: 15, totalLiabilities: 10, totalEquity: 5, difference: 0 } as ReturnType<typeof balanceSheet>
  assert.deepEqual(balanceSheetGroups(sheet)[1].rows.at(-1), ['Total Liabilities & Equity', 15])
})

test('receivables have both the aging and the invoice table', () => {
  const row = { shipment: { trackingNumber: 'KML-SHP-1', createdAt: '2026-12-01', currency: 'USD' }, invoice: 50, paid: 20, balance: 30, customer: undefined } as unknown as ReceivableRow
  const sections = receivableSections([row], '2026-12-24')
  assert.equal(sections.length, 2)
  assert.deepEqual(sections[1].rows[0], ['KML-SHP-1', '—', '2026-12-01', '23', '50', '20', '30', 'USD'])
  assert.equal(receivableSections([], '2026-12-24').length, 1)
})

test('the date range of a customer statement covers invoices and payments alike', () => {
  const shipments = ['2026-11-01', '2026-12-10'].map((createdAt, index) => ({ id: `s${index}`, customerId: 'c1', trackingNumber: `T${index}`, createdAt, currency: 'USD', totalAmount: 50, amountPaid: 0 })) as Shipment[]
  const payments = [{ shipmentId: 's0', date: '2026-12-12', receiptNumber: 'R1', amount: 20, currency: 'USD' }] as PaymentRecord[]
  const customers = [{ id: 'c1', name: 'Asha', company: '' }] as Customer[]
  assert.equal(customerStatementSections('c1', customers, shipments, payments, [])[0].rows.length, 4)
  assert.deepEqual(customerStatementSections('c1', customers, shipments, payments, [], '2026-12-01')[0].rows.map(row => row[1]), ['', 'T1', 'R1', ''])
  assert.deepEqual(customerStatementSections('', customers, shipments, payments, [], '2026-12-01')[0].rows, [
    ['Asha', '—', 'USD', '$ 50.00', '$ 50.00', '$ 20.00', '$ 80.00'], ['Total', '', 'USD', '$ 50.00', '$ 50.00', '$ 20.00', '$ 80.00'],
  ])
})
