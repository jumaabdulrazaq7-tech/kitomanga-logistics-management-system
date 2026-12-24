import { periodStart } from './operationsReports.ts'

export interface QuickRange { label: string; from: string; to: string }

/** First and last day of quick date choices, in the company's time zone. */
export function quickRanges(today: string): QuickRange[] {
  const month = periodStart(today, 'month')
  const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  const week = periodStart(today, 'week')
  const lastWeekEnd = dayBefore(week)
  const lastMonthEnd = dayBefore(month)
  return [
    { label: 'All dates', from: '', to: '' },
    { label: 'This week', from: week, to: today },
    { label: 'Last week', from: periodStart(lastWeekEnd, 'week'), to: lastWeekEnd },
    { label: 'This month', from: month, to: today },
    { label: 'Last month', from: periodStart(lastMonthEnd, 'month'), to: lastMonthEnd },
    { label: 'This year', from: `${today.slice(0, 4)}-01-01`, to: today },
  ]
}
