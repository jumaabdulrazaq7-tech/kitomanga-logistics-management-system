import { businessToday } from '../lib/businessDate'
import { quickRanges } from '../lib/dateRanges'

interface Props { from: string; to: string; onChange: (from: string, to: string) => void }

/** Buttons for the usual report periods (this week, last month, …). */
export default function QuickDates({ from, to, onChange }: Props) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Quick dates">
      {quickRanges(businessToday()).map(range => {
        const active = range.from === from && range.to === to
        return <button key={range.label} type="button" aria-pressed={active} onClick={() => onChange(range.from, range.to)}
          className={`min-h-9 rounded-lg border px-3 text-xs font-semibold ${active ? 'border-navy-900 bg-navy-900 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>{range.label}</button>
      })}
    </div>
  )
}
