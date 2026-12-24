// Operations reports: how much cargo moved, for whom, where to, and how long it
// took. Everything is worked out from the shipments already loaded in the app.
import type { Customer, Shipment, ShipmentStatus } from '../types'
import { STATUS_ORDER, shipmentStatusLabel, statusRank } from '../types/index.ts'
import { businessDate } from './businessDate.ts'
import { daysBetween, LONG_WAIT_DAYS } from './dashboardStats.ts'
import type { ReportSection } from './reportSection.ts'

export type PeriodGrouping = 'day' | 'week' | 'month'

export interface CargoDates {
  received?: string
  /** Left Dubai: the first time the shipment reached Dispatched or any later status. */
  shipped?: string
  arrived?: string
  delivered?: string
  /** False when staff skipped straight to a later status, so the date is not when that step really happened. */
  shippedRecorded: boolean
  arrivedRecorded: boolean
}

/** YYYY-MM-DD in the company's time zone; plain dates are kept as they are. */
function toDate(value: string | undefined): string | undefined {
  if (!value) return undefined
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const at = new Date(value.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T').replace(/([+-]\d{2})$/, '$1:00'))
  return Number.isNaN(at.getTime()) ? value.slice(0, 10) : businessDate(at)
}

/**
 * When a shipment was received, left, arrived and was delivered. A step counts
 * only while the shipment is still at or past it, so a status corrected back to
 * an earlier step takes the cargo out of "shipped" again. Staff may skip steps:
 * cargo marked Arrived without Dispatched counts as shipped on that day.
 */
export function cargoDates(shipment: Shipment): CargoDates {
  const events = shipment.statusHistory
    .filter(event => (!event.eventType || event.eventType === 'STATUS') && event.status && event.timestamp)
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
  const reached = (milestone: ShipmentStatus, fallback: string | undefined) => {
    if (statusRank(shipment.status) < statusRank(milestone)) return undefined
    let first: (typeof events)[number] | undefined
    for (let index = events.length - 1; index >= 0 && statusRank(events[index].status) >= statusRank(milestone); index--) first = events[index]
    return { date: toDate(first?.timestamp ?? fallback), status: first?.status ?? milestone }
  }
  const shipped = reached('DISPATCHED', shipment.dispatchedAt ?? shipment.arrivedAt ?? shipment.deliveredAt)
  const arrived = reached('ARRIVED', shipment.arrivedAt ?? shipment.deliveredAt)
  const delivered = reached('DELIVERED', shipment.deliveredAt)
  return {
    received: toDate(shipment.createdAt),
    shipped: shipped?.date,
    arrived: arrived?.date,
    delivered: delivered && (toDate(shipment.deliveredAt) ?? delivered.date),
    shippedRecorded: Boolean(shipped?.date) && statusRank(shipped!.status) < statusRank('ARRIVED'),
    arrivedRecorded: Boolean(arrived?.date) && statusRank(arrived!.status) < statusRank('DELIVERED'),
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/** First day of the day, week (Monday) or month that holds `date`. */
export function periodStart(date: string, grouping: PeriodGrouping): string {
  if (grouping === 'day') return date
  if (grouping === 'month') return `${date.slice(0, 7)}-01`
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
  return addDays(date, -((weekday + 6) % 7))
}

function nextPeriod(start: string, grouping: PeriodGrouping): string {
  if (grouping === 'day') return addDays(start, 1)
  if (grouping === 'week') return addDays(start, 7)
  return periodStart(addDays(start, 31), 'month')
}

export function formatReportDate(date: string): string {
  const [year, month, day] = date.split('-')
  return `${day} ${MONTHS[Number(month) - 1]} ${year}`
}

export function periodLabel(start: string, grouping: PeriodGrouping): string {
  if (grouping === 'day') return formatReportDate(start)
  if (grouping === 'month') return `${MONTHS[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`
  return `${formatReportDate(start)} – ${formatReportDate(addDays(start, 6))}`
}

const STEPS = ['received', 'shipped', 'arrived', 'delivered'] as const
type Step = (typeof STEPS)[number]
export interface CargoTotals { shipments: number; pieces: number; kg: number; cbm: number }
type StepTotals = Record<Step, CargoTotals>

const emptyTotals = (): CargoTotals => ({ shipments: 0, pieces: 0, kg: 0, cbm: 0 })
const emptySteps = (): StepTotals => ({ received: emptyTotals(), shipped: emptyTotals(), arrived: emptyTotals(), delivered: emptyTotals() })
const round = (value: number) => Math.round(value * 100) / 100

function addCargo(totals: CargoTotals, shipment: Shipment) {
  totals.shipments += 1
  totals.pieces += shipment.pcs || 0
  totals.kg = round(totals.kg + (shipment.weightKg || 0))
  // CBM is measured to 4 decimals, so keep them while adding up.
  totals.cbm = Math.round((totals.cbm + (shipment.volumeCbm || 0)) * 10_000) / 10_000
}

export interface ReportRange { from?: string; to?: string }
const inRange = (date: string | undefined, { from, to }: ReportRange): date is string =>
  Boolean(date) && (!from || date! >= from) && (!to || date! <= to)

/** Cargo received, shipped, arrived and delivered in each period, each counted on its own date. */
export function cargoMovement(shipments: Shipment[], grouping: PeriodGrouping, range: ReportRange = {}) {
  const byPeriod = new Map<string, StepTotals>()
  const byMethod = new Map<string, StepTotals>()
  const total = emptySteps()
  for (const shipment of shipments) {
    const dates = cargoDates(shipment)
    for (const step of STEPS) {
      const date = dates[step]
      if (!inRange(date, range)) continue
      const start = periodStart(date, grouping)
      if (!byPeriod.has(start)) byPeriod.set(start, emptySteps())
      if (!byMethod.has(shipment.shipmentType)) byMethod.set(shipment.shipmentType, emptySteps())
      addCargo(byPeriod.get(start)![step], shipment)
      addCargo(byMethod.get(shipment.shipmentType)![step], shipment)
      addCargo(total[step], shipment)
    }
  }
  // Periods with no cargo are listed too, so a quiet week is visible.
  const starts = [...byPeriod.keys()].sort()
  const periods: Array<{ start: string; label: string; totals: StepTotals }> = []
  if (starts.length) {
    for (let start = starts[0]; start <= starts[starts.length - 1]; start = nextPeriod(start, grouping)) {
      periods.push({ start, label: periodLabel(start, grouping), totals: byPeriod.get(start) ?? emptySteps() })
    }
  }
  return { periods, byMethod: [...byMethod.entries()].sort(([a], [b]) => a.localeCompare(b)), total }
}

const number = (value: number, digits = 2) => value.toLocaleString('en-US', { maximumFractionDigits: digits })
const kg = (value: number) => number(value)
const cbm = (value: number) => number(value, 4)
const share = (part: number, whole: number) => whole > 0 ? `${number(part / whole * 100, 1)}%` : '—'

const STEP_HEADERS = ['Received in Dubai', 'Shipped', 'Arrived', 'Delivered']

export function movementSections(shipments: Shipment[], grouping: PeriodGrouping, range: ReportRange = {}): ReportSection[] {
  const { periods, byMethod, total } = cargoMovement(shipments, grouping, range)
  const table = (title: string, pick: (totals: CargoTotals) => string): ReportSection => ({
    title,
    headers: ['Period', ...STEP_HEADERS],
    rows: periods.length ? [
      ...periods.map(period => [period.label, ...STEPS.map(step => pick(period.totals[step]))]),
      ['Total', ...STEPS.map(step => pick(total[step]))],
    ] : [],
    numeric: [1, 2, 3, 4],
    totalRows: periods.length ? [periods.length] : [],
  })
  const sections = [
    table('Weight (kg)', totals => kg(totals.kg)),
    table('Number of shipments', totals => number(totals.shipments)),
  ]
  if (STEPS.some(step => total[step].cbm > 0)) sections.push(table('Volume (CBM)', totals => cbm(totals.cbm)))
  if (byMethod.length > 1) {
    sections.push({
      title: 'Air and sea (kg)',
      headers: ['Method', ...STEP_HEADERS],
      rows: byMethod.map(([method, totals]) => [method, ...STEPS.map(step => kg(totals[step].kg))]),
      numeric: [1, 2, 3, 4],
    })
  }
  return sections
}

export function customerNames(customers: Customer[]): (shipment: Shipment) => string {
  const names = new Map(customers.map(customer => [customer.id, customer.company || customer.name]))
  return shipment => names.get(shipment.customerId) || shipment.customerNameSnapshot || '—'
}

function groupedCargo(header: string, shipments: Shipment[], keyOf: (shipment: Shipment) => { key: string; label: string }): ReportSection {
  const groups = new Map<string, { label: string; totals: CargoTotals }>()
  const total = emptyTotals()
  for (const shipment of shipments) {
    const { key, label } = keyOf(shipment)
    if (!groups.has(key)) groups.set(key, { label, totals: emptyTotals() })
    addCargo(groups.get(key)!.totals, shipment)
    addCargo(total, shipment)
  }
  const cells = (label: string, totals: CargoTotals) =>
    [label, number(totals.shipments), number(totals.pieces), kg(totals.kg), cbm(totals.cbm), share(totals.kg, total.kg)]
  const rows = [...groups.values()]
    .sort((a, b) => b.totals.kg - a.totals.kg || b.totals.shipments - a.totals.shipments || a.label.localeCompare(b.label))
    .map(group => cells(group.label, group.totals))
  return {
    headers: [header, 'Shipments', 'Pieces', 'Kg', 'CBM', 'Share of kg'],
    rows: rows.length ? [...rows, cells('Total', total)] : [],
    numeric: [1, 2, 3, 4, 5],
    verbatim: [0],
    totalRows: rows.length ? [rows.length] : [],
  }
}

export function customerCargoSections(shipments: Shipment[], customers: Customer[]): ReportSection[] {
  const nameOf = customerNames(customers)
  return [groupedCargo('Customer', shipments, shipment => ({ key: shipment.customerId || nameOf(shipment), label: nameOf(shipment) }))]
}

/** Cities are typed by staff, so "singida" and "Singida" are one destination. */
export function destinationSections(shipments: Shipment[]): ReportSection[] {
  return [groupedCargo('Destination', shipments, shipment => {
    const city = shipment.destinationCity?.trim() || '—'
    return { key: city.toLowerCase(), label: city.charAt(0).toUpperCase() + city.slice(1) }
  })]
}

/** Days between steps, using only steps staff really recorded (skipped steps would look like 0 days). */
export function transitSections(shipments: Shipment[]): ReportSection[] {
  const stages: Array<{ label: string; days: number[] }> = [
    { label: 'Received to shipped', days: [] }, { label: 'Shipped to arrived', days: [] },
    { label: 'Arrived to delivered', days: [] }, { label: 'Received to arrived (whole trip)', days: [] },
  ]
  const push = (index: number, from: string | undefined, to: string | undefined) => {
    if (!from || !to) return
    const days = daysBetween(from, to)
    if (days >= 0) stages[index].days.push(days)
  }
  for (const shipment of shipments) {
    const dates = cargoDates(shipment)
    if (dates.shippedRecorded) {
      push(0, dates.received, dates.shipped)
      if (dates.arrivedRecorded) push(1, dates.shipped, dates.arrived)
    }
    if (dates.arrivedRecorded) {
      push(2, dates.arrived, dates.delivered)
      push(3, dates.received, dates.arrived)
    }
  }
  return [{
    headers: ['Stage', 'Shipments measured', 'Average days', 'Fastest', 'Slowest'],
    rows: stages.map(({ label, days }) => [label, String(days.length), ...(days.length
      ? [number(days.reduce((sum, value) => sum + value, 0) / days.length, 1), String(Math.min(...days)), String(Math.max(...days))]
      : ['—', '—', '—'])]),
    numeric: [1, 2, 3, 4],
  }]
}

/** Cargo not yet delivered, by status, plus everything that has waited too long. */
export function cargoInHandSections(shipments: Shipment[], customers: Customer[], today: string): ReportSection[] {
  const nameOf = customerNames(customers)
  const open = shipments.filter(shipment => shipment.status !== 'DELIVERED')
  const ageOf = (shipment: Shipment) => Math.max(0, daysBetween(toDate(shipment.createdAt) ?? today, today))
  const total = emptyTotals()
  open.forEach(shipment => addCargo(total, shipment))
  const cells = (label: string, totals: CargoTotals, own: Shipment[]) =>
    [label, number(totals.shipments), number(totals.pieces), kg(totals.kg), cbm(totals.cbm), String(own.reduce((oldest, shipment) => Math.max(oldest, ageOf(shipment)), 0))]
  const rows = STATUS_ORDER.flatMap(status => {
    const own = open.filter(shipment => shipment.status === status)
    if (!own.length) return []
    const totals = emptyTotals()
    own.forEach(shipment => addCargo(totals, shipment))
    return [cells(shipmentStatusLabel(status), totals, own)]
  })
  const late = open.filter(shipment => ageOf(shipment) >= LONG_WAIT_DAYS).sort((a, b) => ageOf(b) - ageOf(a))
  return [
    {
      title: 'Cargo by status',
      headers: ['Status', 'Shipments', 'Pieces', 'Kg', 'CBM', 'Oldest (days)'],
      rows: rows.length ? [...rows, cells('Total', total, open)] : [],
      numeric: [1, 2, 3, 4, 5],
      totalRows: rows.length ? [rows.length] : [],
    },
    {
      title: `Not delivered after ${LONG_WAIT_DAYS} days or more`,
      headers: ['Tracking #', 'Customer', 'Status', 'Received', 'Days', 'Kg'],
      rows: late.map(shipment => [shipment.trackingNumber, nameOf(shipment), shipmentStatusLabel(shipment.status), formatReportDate(toDate(shipment.createdAt) ?? today), String(ageOf(shipment)), kg(shipment.weightKg)]),
      numeric: [4, 5],
      verbatim: [1],
    },
  ]
}

const oldestFirst = (a: Shipment, b: Shipment) => a.createdAt.localeCompare(b.createdAt) || a.trackingNumber.localeCompare(b.trackingNumber)
const receivedLabel = (shipment: Shipment) => { const date = toDate(shipment.createdAt); return date ? formatReportDate(date) : '—' }

export function registerSections(shipments: Shipment[], customers: Customer[]): ReportSection[] {
  const nameOf = customerNames(customers)
  const total = emptyTotals()
  shipments.forEach(shipment => addCargo(total, shipment))
  const rows = [...shipments].sort(oldestFirst).map(shipment => [
    receivedLabel(shipment), shipment.trackingNumber, nameOf(shipment), shipment.shipmentType, shipment.destinationCity || '—',
    shipmentStatusLabel(shipment.status), number(shipment.pcs || 0), kg(shipment.weightKg), cbm(shipment.volumeCbm),
  ])
  return [{
    headers: ['Received', 'Tracking #', 'Customer', 'Method', 'Destination', 'Status', 'Pieces', 'Kg', 'CBM'],
    rows: rows.length ? [...rows, ['Total', `${number(total.shipments)} shipments`, '', '', '', '', number(total.pieces), kg(total.kg), cbm(total.cbm)]] : [],
    numeric: [6, 7, 8],
    verbatim: [2, 4],
    totalRows: rows.length ? [rows.length] : [],
  }]
}

export const hasNoWeight = (shipment: Shipment) => !(shipment.weightKg > 0)

export function missingWeightSections(shipments: Shipment[], customers: Customer[]): ReportSection[] {
  const nameOf = customerNames(customers)
  return [{
    headers: ['Received', 'Tracking #', 'Customer', 'Method', 'Status', 'Pieces'],
    rows: shipments.filter(hasNoWeight).sort(oldestFirst).map(shipment => [
      receivedLabel(shipment), shipment.trackingNumber, nameOf(shipment), shipment.shipmentType, shipmentStatusLabel(shipment.status), number(shipment.pcs || 0),
    ]),
    numeric: [5],
    verbatim: [2],
  }]
}

/** Shipments received in the range (voided ones never count in any report). */
export function receivedInRange(shipments: Shipment[], range: ReportRange): Shipment[] {
  return shipments.filter(shipment => inRange(toDate(shipment.createdAt), range))
}

/** Shipments with any step in the range: the ones the Cargo Moved report counts. */
export function movedInRange(shipments: Shipment[], range: ReportRange): Shipment[] {
  return shipments.filter(shipment => { const dates = cargoDates(shipment); return STEPS.some(step => inRange(dates[step], range)) })
}
