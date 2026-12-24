import type { ReactNode } from 'react'
import type { ReportSection } from '../lib/reportSection'

interface Props {
  section: ReportSection
  /** Optional last column with a button per row (never part of the downloads). */
  action?: { header: string; render: (rowIndex: number) => ReactNode }
}

/** One report table on screen; the same section goes into the PDF and CSV. */
export default function ReportTable({ section, action }: Props) {
  const { title, headers, rows } = section
  const numeric = new Set(section.numeric)
  const verbatim = new Set(section.verbatim)
  const totals = new Set(section.totalRows)
  return (
    <div>
      {title && <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">{title}</h3>}
      <div className="overflow-x-auto">
        <table className={`w-full text-sm ${headers.length > 2 ? 'min-w-[640px]' : ''}`}>
          <thead>
            <tr className="border-b bg-slate-50">
              {headers.map((header, index) => <th key={header} className={`px-3 py-2 text-[10px] font-bold uppercase tracking-wide text-slate-500 ${numeric.has(index) ? 'text-right' : 'text-left'}`}>{header}</th>)}
              {action && <th className="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wide text-slate-500">{action.header}</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row, rowIndex) => (
              <tr key={row[0] + rowIndex} className={totals.has(rowIndex) ? 'border-t-2 border-slate-300 font-bold text-slate-900' : ''}>
                {row.map((cell, index) => <td key={index} translate={verbatim.has(index) && !totals.has(rowIndex) ? 'no' : undefined} className={`px-3 py-2.5 ${numeric.has(index) ? 'text-right tabular-nums' : ''}`}>{cell}</td>)}
                {action && <td className="px-3 py-2.5">{action.render(rowIndex)}</td>}
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={headers.length + (action ? 1 : 0)} className="py-10 text-center text-slate-400">No records for this selection.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
