import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import PageHeader from '../components/PageHeader'
import ReportTable from '../components/ReportTable'
import { businessToday } from '../lib/businessDate'
import { downloadCsvText } from '../lib/csv'
import {
  cargoInHandSections, customerCargoSections, destinationSections, formatReportDate, hasNoWeight, missingWeightSections,
  movedInRange, movementSections, periodStart, receivedInRange, registerSections, transitSections, type PeriodGrouping,
} from '../lib/operationsReports'
import { reportFileName, sectionsToCsv, type ReportSection } from '../lib/reportSection'
import { useAppStore } from '../store/useAppStore'
import { useAuthStore } from '../store/useAuthStore'
import type { ShipmentType } from '../types'

const REPORTS = [
  { id: 'movement', label: 'Cargo Moved', about: 'Kg, shipments and CBM per day, week or month. Each figure is counted on the day that step happened. A shipment sent in parts is counted in full when its status becomes Dispatched.' },
  { id: 'customers', label: 'Cargo by Customer', about: 'Which customers brought the most cargo, for shipments received in the period.' },
  { id: 'destinations', label: 'Cargo by Destination', about: 'Where the cargo goes, for shipments received in the period.' },
  { id: 'transit', label: 'Transit Time', about: 'How many days each stage takes, for shipments received in the period. Only stages whose status was recorded are measured.' },
  { id: 'in-hand', label: 'Cargo Not Delivered', about: 'All cargo not delivered yet, as it stands today, and what has waited too long.' },
  { id: 'register', label: 'Shipment Register', about: 'Every shipment received in the period.' },
  { id: 'missing-weight', label: 'Shipments Without Kg', about: 'Shipments received in the period with no kg recorded, usually cargo charged per piece.' },
] as const
type ReportId = typeof REPORTS[number]['id']

const GROUPINGS: { value: PeriodGrouping; label: string }[] = [
  { value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' },
]

/** First and last day of quick date choices, in the company's time zone. */
function quickRanges(today: string) {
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

export default function OperationsReports() {
  const { shipments, customers, settings } = useAppStore()
  const currentUser = useAuthStore(state => state.currentUser)
  const [reportId, setReportId] = useState<ReportId>('movement')
  const [grouping, setGrouping] = useState<PeriodGrouping>('week')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [method, setMethod] = useState<ShipmentType | ''>('')
  const [pdfBusy, setPdfBusy] = useState(false)

  const today = businessToday()
  const report = REPORTS.find(item => item.id === reportId)!
  const usesDates = reportId !== 'in-hand'
  const groupingLabel = GROUPINGS.find(item => item.value === grouping)!.label
  const title = reportId === 'movement' ? `${report.label} (${groupingLabel})` : report.label
  const period = usesDates
    ? `Period: ${from ? formatReportDate(from) : 'Beginning'} to ${to ? formatReportDate(to) : 'Today'}`
    : `As of ${formatReportDate(today)}`

  const { sections, withoutKg } = useMemo((): { sections: ReportSection[]; withoutKg: number } => {
    const live = shipments.filter(shipment => !shipment.voidedAt && (!method || shipment.shipmentType === method))
    const range = { from: from || undefined, to: to || undefined }
    const received = receivedInRange(live, range)
    const open = live.filter(shipment => shipment.status !== 'DELIVERED')
    const count = (list: typeof live) => list.filter(hasNoWeight).length
    switch (reportId) {
      case 'movement': return { sections: movementSections(live, grouping, range), withoutKg: count(movedInRange(live, range)) }
      case 'customers': return { sections: customerCargoSections(received, customers), withoutKg: count(received) }
      case 'destinations': return { sections: destinationSections(received), withoutKg: count(received) }
      case 'transit': return { sections: transitSections(received), withoutKg: 0 }
      case 'in-hand': return { sections: cargoInHandSections(live, customers, today), withoutKg: count(open) }
      case 'register': return { sections: registerSections(received, customers), withoutKg: count(received) }
      case 'missing-weight': return { sections: missingWeightSections(received, customers), withoutKg: 0 }
    }
  }, [shipments, customers, reportId, grouping, from, to, method, today])

  const weightWarning = withoutKg === 1
    ? '1 shipment in this report has no kg recorded, so the real weight is higher than shown.'
    : `${withoutKg} shipments in this report have no kg recorded, so the real weight is higher than shown.`

  async function downloadPdf() {
    setPdfBusy(true)
    try {
      const { downloadReportPDF } = await import('../lib/pdf')
      await downloadReportPDF({
        title, period, sections,
        details: [`Method: ${method || 'Air Cargo and Sea Cargo'}`, `Prepared by: ${currentUser?.name || 'System'}`],
        notes: [report.about, ...(withoutKg ? [weightWarning] : [])],
      }, settings, today)
    } catch (error) {
      console.error('[OperationsReports] PDF failed:', error)
      toast.error('The PDF could not be created. Please try again.')
    } finally { setPdfBusy(false) }
  }

  return (
    <div className="app-page">
      <PageHeader title="Operations Reports" description="How much cargo moved, for whom and how fast" action={
        <div className="flex flex-wrap gap-2">
          <button onClick={() => downloadCsvText(reportFileName(title, today), sectionsToCsv(sections))} className="secondary-button">Export Excel (CSV)</button>
          <button onClick={downloadPdf} disabled={pdfBusy} className="primary-button">{pdfBusy ? 'Preparing PDF…' : 'Download PDF'}</button>
        </div>
      } />

      <div className="mb-5 space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <select value={reportId} onChange={event => setReportId(event.target.value as ReportId)} aria-label="Choose report" className="form-input">
            {REPORTS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          {reportId === 'movement' && <select value={grouping} onChange={event => setGrouping(event.target.value as PeriodGrouping)} aria-label="Group by" className="form-input">
            {GROUPINGS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>}
          <select value={method} onChange={event => setMethod(event.target.value as ShipmentType | '')} aria-label="Shipping method" className="form-input">
            <option value="">Air and sea</option><option value="Air Cargo">Air Cargo</option><option value="Sea Cargo">Sea Cargo</option>
          </select>
          {usesDates && <>
            <input type="date" aria-label="From date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} className="form-input" />
            <input type="date" aria-label="To date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} className="form-input" />
          </>}
        </div>
        {usesDates && <div className="flex flex-wrap gap-2" role="group" aria-label="Quick dates">
          {quickRanges(today).map(range => {
            const active = range.from === from && range.to === to
            return <button key={range.label} type="button" aria-pressed={active} onClick={() => { setFrom(range.from); setTo(range.to) }}
              className={`min-h-9 rounded-lg border px-3 text-xs font-semibold ${active ? 'border-navy-900 bg-navy-900 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>{range.label}</button>
          })}
        </div>}
      </div>

      {withoutKg > 0 && <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <span>{weightWarning}</span>
        <button type="button" onClick={() => { setReportId('missing-weight'); setFrom(''); setTo('') }} className="font-bold underline">Show them</button>
      </div>}

      <section className="premium-card overflow-hidden">
        <header className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-xl font-bold text-slate-900">{title}</h2>
          <p className="mt-1 text-xs font-semibold text-slate-600">{period}</p>
          <p className="mt-1 max-w-3xl text-xs text-slate-500">{report.about}</p>
        </header>
        <div className="space-y-6 p-4 sm:p-5">
          {sections.map((section, index) => <ReportTable key={section.title ?? index} section={section} />)}
        </div>
      </section>
    </div>
  )
}
