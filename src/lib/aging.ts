import type { Currency } from '../types'
import { daysBetween } from './dashboardStats.ts'

// How long invoices have been unpaid, in the usual 0-30 / 31-60 / 61-90 / 90+ day groups.

export const AGING_BUCKETS = ['0-30', '31-60', '61-90', '90+'] as const
export type AgingBucket = (typeof AGING_BUCKETS)[number]

export function agingBucket(days: number): AgingBucket {
  if (days <= 30) return '0-30'
  if (days <= 60) return '31-60'
  if (days <= 90) return '61-90'
  return '90+'
}

export type AgingTable = Partial<Record<Currency, Record<AgingBucket, number>>>

/** Sums each unpaid balance into its age group, per currency. `since` is the invoice (shipment) date. */
export function agingByCurrency(rows: Array<{ balance: number; currency: Currency; since: string }>, today: string): AgingTable {
  const table: AgingTable = {}
  for (const row of rows) {
    if (row.balance <= 0.005) continue
    const line = table[row.currency] ?? { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 }
    const bucket = agingBucket(Math.max(0, daysBetween(row.since, today)))
    line[bucket] = Math.round((line[bucket] + row.balance) * 100) / 100
    table[row.currency] = line
  }
  return table
}
