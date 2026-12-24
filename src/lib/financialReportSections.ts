// The tables of the financial reports, shared by the screen, PDF and CSV.
import type { CargoExtraCharge, Currency, Customer, ExchangeRate, ExchangeRatePolicy, Expense, JournalEntry, PaymentRecord, Shipment } from '../types'
import { formatAmount } from '../types/index.ts'
import {
  convertFromUsdBase, shipmentFinancialSummary,
  type accountLedger, type balanceSheet, type cashFlow, type incomeStatement, type reportIntegrity, type trialBalance, type ReportingCurrency,
} from './accounting.ts'
import { AGING_BUCKETS, agingByCurrency, type AgingBucket } from './aging.ts'
import { daysBetween } from './dashboardStats.ts'
import type { ReportSection } from './reportSection.ts'

export type AmountRow = readonly [label: string, amount: number]
export interface AmountGroup { title: string; rows: AmountRow[] }

/** How amounts are shown: the reporting currency, and each transaction's own historical rate. */
export interface ReportMoney { currency: ReportingCurrency; exchangeRates: ExchangeRate[]; policy: ExchangeRatePolicy }

export interface ReceivableRow { shipment: Shipment; invoice: number; paid: number; balance: number; customer: Customer | undefined }

/** Label + amount rows; the last one is the total. */
export function amountSection(rows: readonly AmountRow[], currency: ReportingCurrency, title?: string, totalLast = true): ReportSection {
  return {
    title,
    headers: ['Item', `Amount (${currency})`],
    rows: rows.map(([label, amount]) => [label, formatAmount(amount, currency)]),
    numeric: [1],
    totalRows: totalLast ? [rows.length - 1] : [],
  }
}

export function incomeStatementGroups(statement: ReturnType<typeof incomeStatement>) {
  // 4090 "Other Income" is its own seeded account (see 20260815013917_double_entry_accounting.sql),
  // distinct from cargo/service revenue by code — splitting on it is reading
  // an existing category, not inventing one. No COGS/Gross Profit or
  // "Other Expenses" section is rendered: no cost-of-sales account subtype
  // or non-operating-expense account exists in the schema, and the brief is
  // explicit not to invent categories that aren't in the database.
  const row = (item: { account: { name: string }; amount: number }): AmountRow => [item.account.name, item.amount]
  const sum = (items: Array<{ amount: number }>) => items.reduce((total, item) => total + item.amount, 0)
  const otherIncome = statement.revenue.filter(item => item.account.code === '4090')
  const operating = statement.revenue.filter(item => item.account.code !== '4090')
  const revenue: AmountGroup = { title: 'Revenue', rows: [...operating.map(row), ['Total Revenue', sum(operating)]] }
  const expenses: AmountGroup = { title: 'Operating Expenses', rows: [...statement.expenses.map(row), ['Total Operating Expenses', statement.totalExpenses]] }
  const other: AmountGroup | undefined = otherIncome.length
    ? { title: 'Other Income', rows: [...otherIncome.map(row), ['Total Other Income', sum(otherIncome)]] }
    : undefined
  return { revenue, expenses, other, operatingProfit: sum(operating) - statement.totalExpenses, netProfit: statement.netProfit }
}

export function incomeStatementSections(statement: ReturnType<typeof incomeStatement>, currency: ReportingCurrency): ReportSection[] {
  const groups = incomeStatementGroups(statement)
  return [
    ...[groups.revenue, groups.expenses, ...(groups.other ? [groups.other] : [])].map(group => amountSection(group.rows, currency, group.title)),
    amountSection([['Operating Profit', groups.operatingProfit], ['Net Profit', groups.netProfit]], currency, 'Profit'),
  ]
}

/** No Current/Non-current split: accounting_accounts has no asset/liability subtype column to split on. */
export function balanceSheetGroups(sheet: ReturnType<typeof balanceSheet>): AmountGroup[] {
  const row = (item: { account: { name: string }; amount: number }): AmountRow => [item.account.name, item.amount]
  return [
    { title: 'Assets', rows: [...sheet.assets.map(row), ['Total Assets', sheet.totalAssets]] },
    { title: 'Liabilities & Equity', rows: [
      ...sheet.liabilities.map(row), ['Total Liabilities', sheet.totalLiabilities],
      ...sheet.equityAccounts.map(row), ['Current Period Profit', sheet.currentProfit], ['Total Equity', sheet.totalEquity],
      ['Total Liabilities & Equity', sheet.totalLiabilities + sheet.totalEquity],
    ] },
  ]
}

export function dashboardRows(statement: ReturnType<typeof incomeStatement>, sheet: ReturnType<typeof balanceSheet>, cash: ReturnType<typeof cashFlow>, receivable: number): AmountRow[] {
  return [['Revenue', statement.totalRevenue], ['Expenses', statement.totalExpenses], ['Net Profit', statement.netProfit], ['Cash Movement', cash.netOperatingCash], ['Receivables', receivable], ['Total Assets', sheet.totalAssets]]
}

export function integritySection(integrity: ReturnType<typeof reportIntegrity>): ReportSection {
  return {
    title: 'Ledger integrity (checked in USD)',
    headers: ['Check', 'Result'],
    rows: [['Debits = credits', integrity.debitsEqualCredits ? 'PASS' : 'FAIL'], ['Assets = liabilities + equity', integrity.accountingEquationHolds ? 'PASS' : 'FAIL']],
  }
}

export function cashFlowRows(cash: ReturnType<typeof cashFlow>): AmountRow[] {
  return [['Customer receipts', cash.customerReceipts], ['Other income receipts', cash.otherIncome], ['Expense payments', -cash.expensePayments], ['Net operating cash', cash.netOperatingCash]]
}

export function shippingRevenueRows(revenue: { air: number; sea: number; other: number; total: number }): AmountRow[] {
  return [['AIR revenue', revenue.air], ['SEA revenue', revenue.sea], ['Other revenue', revenue.other], ['Total revenue', revenue.total]]
}

export function trialBalanceSection(rows: ReturnType<typeof trialBalance>, currency: ReportingCurrency): ReportSection {
  return {
    headers: ['Code', 'Account', 'Debit', 'Credit', 'Balance'],
    rows: rows.filter(row => row.debit || row.credit).map(row => [row.account.code, row.account.name, formatAmount(row.debit, currency), formatAmount(row.credit, currency), formatAmount(row.balance, currency)]),
    numeric: [2, 3, 4],
  }
}

export function ledgerSection(rows: ReturnType<typeof accountLedger>, currency: ReportingCurrency): ReportSection {
  return {
    headers: ['Date', 'Entry', 'Description', 'Debit', 'Credit', 'Running Balance'],
    rows: rows.map(row => [row.entry.entryDate, row.entry.entryNumber, row.line.description || row.entry.description, formatAmount(row.line.debit, currency), formatAmount(row.line.credit, currency), formatAmount(row.runningBalance, currency)]),
    numeric: [3, 4, 5],
  }
}

// Reporting Amount here is computed per-row (not from the pre-converted
// display dataset) because these rows come from raw scoped
// entries/payments/expenses, each on its own transaction date — exactly
// the "convert using this transaction's own historical rate" rule.
function reportingCell(amountUsd: number, date: string, { currency, exchangeRates, policy }: ReportMoney) {
  const conv = convertFromUsdBase(amountUsd, currency, date, exchangeRates, policy)
  return conv.converted ? formatAmount(conv.amount, currency) : 'No rate for date'
}

export function journalSection(entries: JournalEntry[], money: ReportMoney): ReportSection {
  return {
    headers: ['Entry', 'Date', 'Description', 'Type', 'Original (Transaction Currency)', `Reporting Amount (${money.currency})`],
    rows: entries.map(entry => [entry.entryNumber, entry.entryDate, entry.description, entry.referenceType, `${entry.currency} ${entry.originalAmount.toLocaleString()}`, reportingCell(entry.baseAmount, entry.entryDate, money)]),
    numeric: [4, 5],
  }
}

export function expenseSection(rows: Expense[], money: ReportMoney): ReportSection {
  return {
    headers: ['Number', 'Date', 'Payee / Description', 'Category', 'Original (Transaction Currency)', `Reporting Amount (${money.currency})`, 'Status'],
    rows: rows.map(row => [row.expenseNumber || '—', row.date, row.payee || row.description, row.category, `${row.currency} ${row.amount.toLocaleString()}`, reportingCell(row.reportingAmount ?? 0, row.date, money), row.status || 'LEGACY']),
    numeric: [4, 5],
    verbatim: [2],
  }
}

export function paymentSection(rows: PaymentRecord[], shipmentById: Map<string, Shipment>, money: ReportMoney): ReportSection {
  return {
    headers: ['Receipt', 'Date', 'Shipment', 'Method', 'Original (Transaction Currency)', `Reporting Amount (${money.currency})`, 'Status'],
    rows: rows.map(row => [row.receiptNumber, row.date, (row.shipmentId && shipmentById.get(row.shipmentId)?.trackingNumber) || row.shipmentTrackingSnapshot || '—', row.method, `${row.currency} ${row.amount.toLocaleString()}`, reportingCell(row.reportingAmount ?? 0, row.date, money), row.status || 'LEGACY']),
    numeric: [4, 5],
  }
}

export function receivableSections(rows: ReceivableRow[], today: string): ReportSection[] {
  const aging = agingByCurrency(rows.map(row => ({ balance: row.balance, currency: row.shipment.invoiceCurrency ?? row.shipment.currency, since: row.shipment.createdAt })), today)
  const agingRows = Object.entries(aging) as Array<[Currency, Record<AgingBucket, number>]>
  const sections: ReportSection[] = []
  if (agingRows.length) {
    sections.push({
      title: 'How long balances have been unpaid',
      headers: ['Currency', ...AGING_BUCKETS.map(bucket => `${bucket} days`)],
      rows: agingRows.map(([currency, line]) => [currency, ...AGING_BUCKETS.map(bucket => line[bucket] ? formatAmount(line[bucket], currency) : '—')]),
      numeric: AGING_BUCKETS.map((_, index) => index + 1),
    })
  }
  sections.push({
    headers: ['Tracking', 'Customer', 'Date', 'Days unpaid', 'Invoice', 'Paid', 'Outstanding', 'Currency'],
    rows: [...rows].sort((a, b) => a.shipment.createdAt.localeCompare(b.shipment.createdAt)).map(row => [row.shipment.trackingNumber, row.customer?.company || row.customer?.name || '—', row.shipment.createdAt.slice(0, 10), String(Math.max(0, daysBetween(row.shipment.createdAt, today))), row.invoice.toLocaleString(), row.paid.toLocaleString(), row.balance.toLocaleString(), row.shipment.invoiceCurrency ?? row.shipment.currency]),
    numeric: [3, 4, 5, 6],
    verbatim: [1],
  })
  return sections
}

export function customerStatementSection(customerId: string, shipments: Shipment[], payments: PaymentRecord[], extraCharges: CargoExtraCharge[], from = '', to = ''): ReportSection {
  const own = shipments.filter(item => item.customerId === customerId)
  const ids = new Set(own.map(item => item.id))
  const rows = [
    ...own.map(item => ({
      date: item.createdAt.slice(0, 10), ref: item.trackingNumber, description: 'Invoice and billable cargo charges',
      amount: shipmentFinancialSummary(item.invoiceAmount ?? item.totalAmount, item.amountPaid, extraCharges.filter(charge => charge.shipmentId === item.id && charge.status === 'ACTIVE')).totalDue,
      currency: item.invoiceCurrency ?? item.currency,
    })),
    ...payments.filter(item => item.shipmentId && ids.has(item.shipmentId)).map(item => ({ date: item.date, ref: item.receiptNumber, description: 'Payment received', amount: -item.amount, currency: item.currency })),
  ].filter(row => (!from || row.date >= from) && (!to || row.date <= to)).sort((a, b) => a.date.localeCompare(b.date))
  return {
    headers: ['Date', 'Reference', 'Description', 'Amount', 'Currency'],
    rows: rows.map(row => [row.date, row.ref, row.description, row.amount.toLocaleString(), row.currency]),
    numeric: [3],
  }
}

export function periodSection(rows: Array<{ period: string; revenue: number; expense: number; profit: number }>, currency: ReportingCurrency): ReportSection {
  return {
    headers: ['Period', 'Revenue', 'Expense', 'Profit'],
    rows: rows.map(row => [row.period, formatAmount(row.revenue, currency), formatAmount(row.expense, currency), formatAmount(row.profit, currency)]),
    numeric: [1, 2, 3],
  }
}
