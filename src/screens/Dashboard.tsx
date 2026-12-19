import ShipmentDraftsPanel from '../components/ShipmentDraftsPanel'
import { businessToday } from '../lib/businessDate'
import { useMemo } from 'react'
import { useAppStore } from '../store/useAppStore'
import { useRatesStore } from '../store/useRatesStore'
import { useAuthStore } from '../store/useAuthStore'
import { hasPermission } from '../lib/permissions'
import CustomerLink from '../components/CustomerLink'
import { dashboardStats, LONG_WAIT_DAYS, type AmountByCurrency } from '../lib/dashboardStats'
import { findApplicableExchangeRate } from '../lib/exchangeRateService'
import { formatAmount, STATUS_LABELS, STATUS_ORDER } from '../types'
import type { Currency, ShipmentStatus } from '../types'
import type { Screen } from '../App'

interface Props {
  onNavigate: (screen: Screen, id?: string) => void
  onViewShipmentsByStatus?: (status: ShipmentStatus) => void
}

export default function Dashboard({ onNavigate, onViewShipmentsByStatus }: Props) {
  const { shipments, customers, payments, settings, extraCharges } = useAppStore()
  const exchangeRates = useRatesStore(state => state.exchangeRates)
  const currentUser = useAuthStore(state => state.currentUser)
  const canSeeMoney = hasPermission(currentUser?.role, 'payments.view', currentUser?.permissionsMode, currentUser?.permissions)
  const today = businessToday()
  // Exchange rates are dated in UTC by the database, so they are looked up by the UTC date.
  const rateDay = new Date().toISOString().slice(0, 10)

  const kpis = useMemo(
    () => dashboardStats({ shipments, customers, payments, extraCharges, statuses: STATUS_ORDER }, today),
    [shipments, customers, payments, extraCharges, today],
  )

  const todayFx = exchangeRates.find(rate => rate.rateDate === rateDay)
  const applicableFx = findApplicableExchangeRate(exchangeRates, rateDay, settings.exchangeRatePolicy)

  const canCreate = hasPermission(currentUser?.role, 'shipments.create', currentUser?.permissionsMode, currentUser?.permissions)
  const firstName = (currentUser?.name || '').trim().split(/\s+/)[0]
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  const actions = [
    { key: 'search', label: 'Search Shipment', icon: <SearchIconSm />, onClick: () => onNavigate('shipments') },
    { key: 'packing', label: 'Create Packing List', icon: <ListIcon />, onClick: () => onNavigate('packing-list') },
    { key: 'scan', label: 'Scan Item', icon: <ScanIcon />, onClick: () => onNavigate('scan-item') },
    { key: 'customers', label: 'Customers', icon: <UsersIcon />, onClick: () => onNavigate('customers') },
    { key: 'storage', label: 'Storage', icon: <WarehouseIcon />, onClick: () => onNavigate('storage') },
  ].filter(Boolean) as { key: string; label: string; icon: React.ReactNode; onClick: () => void }[]

  return (
    <div className="app-page space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <h1 className="text-[22px] font-bold leading-tight text-ink"><span>{greeting}</span>{firstName && <>, <span translate="no">{firstName}</span></>}</h1>
          <p className="mt-1 text-sm text-slate-500">Here is what is happening with your cargo today.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canCreate && <button onClick={() => onNavigate('create-shipment')} className="primary-button"><PlusIcon /> Add Shipment</button>}
          {canSeeMoney && <button onClick={() => onNavigate('payments')} className="secondary-button"><ReceiptIcon /> Record Payment</button>}
        </div>
      </div>

      {/* Quick actions */}
      <section className="premium-card" aria-label="Quick Actions">
        <div className="hc-card-head"><h2>Quick Actions</h2></div>
        <div className="grid grid-cols-2 gap-2.5 p-3 sm:p-4 lg:grid-cols-3">
          {actions.map(action => <button key={action.key} onClick={action.onClick} className="hc-action">{action.icon}{action.label}</button>)}
        </div>
      </section>

      <ShipmentDraftsPanel onNavigate={onNavigate} limit={3} />

      <div className={`rounded-xl border p-4 flex flex-wrap items-center gap-4 ${todayFx ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'}`}>
        <div className="min-w-0 flex-1 basis-60">
          <div className="text-xs font-bold uppercase tracking-wide">Today's Exchange Rates</div>
          {todayFx ? <div className="text-sm mt-1">USD/TZS configured ✓ · USD/AED configured ✓</div> : applicableFx?.isCarryForward ? <div className="text-sm mt-1">Today's rates are missing. Using approved rates from {applicableFx.rate.rateDate}.</div> : <div className="text-sm mt-1 font-semibold">Today's exchange rates have not been configured.</div>}
        </div>
        {hasPermission(currentUser?.role, 'settings.edit', currentUser?.permissionsMode, currentUser?.permissions) && <button onClick={() => onNavigate('settings')} className="secondary-button">Update Rates</button>}
      </div>

      {/* KPI row */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard value={kpis.receivedToday} label="Received Today" trend={today} />
        <KpiCard value={kpis.waitingDispatch} label="Awaiting Dispatch" trend="Needs attention" />
        <KpiCard value={kpis.arrived} label="Arrived — Pending" trend="Ready / At port" />
        <KpiCard value={kpis.outstandingCount} label="Unpaid Shipments" trend="Includes delivered cargo not yet paid for" alert={kpis.outstandingCount > 0} />
      </div>

      {/* Shipment lifecycle counts — each tile opens the independent Shipments module pre-filtered to that status */}
      <section className="premium-card">
        <div className="hc-card-head"><h2>Shipments by Status</h2><button type="button" className="hc-link" onClick={() => onNavigate('shipments')}>View all →</button></div>
        <div className="grid grid-cols-2 gap-2 p-4 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7" aria-label="Shipment lifecycle counts">
          {STATUS_ORDER.map(status => (
            <button key={status} type="button" onClick={() => onViewShipmentsByStatus ? onViewShipmentsByStatus(status) : onNavigate('shipments')} className="hc-pipe">
              <span className="bar" style={{ background: PIPE_COLORS[status] }} />
              <div className="n">{kpis.byStatus[status]}</div>
              <div className="l">{STATUS_LABELS[status]}</div>
            </button>
          ))}
        </div>
      </section>

      {canSeeMoney && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <MoneyCard title="Owed by customers" amounts={kpis.outstanding} empty="Nothing owed" tone="text-red-700" />
          <MoneyCard title="Collected today" amounts={kpis.collectedToday} empty="No payments yet today" tone="text-emerald-700" />
          <MoneyCard title={`Collected in ${monthLabel(today)}`} amounts={kpis.collectedThisMonth} empty="No payments this month" tone="text-emerald-700" />
        </div>
      )}

      {canSeeMoney && (kpis.topDebtors.length > 0 || kpis.waitingLong.length > 0) && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="premium-card p-4">
            <h2 className="text-[15px] font-semibold text-ink">Customers who owe the most</h2>
            {kpis.topDebtors.length === 0 ? <p className="mt-3 text-sm text-slate-500">No customer owes anything.</p> : (
              <ul className="mt-2 divide-y divide-slate-100">
                {kpis.topDebtors.map(debtor => (
                  <li key={debtor.customerId || debtor.name} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <div className="min-w-0">
                      <CustomerLink customerId={debtor.customerId} onNavigate={onNavigate} className="truncate font-semibold text-slate-800">{debtor.name}</CustomerLink>
                      <div className="text-xs text-slate-400">{debtor.shipmentCount} unpaid shipment{debtor.shipmentCount === 1 ? '' : 's'}</div>
                    </div>
                    <div className="shrink-0 text-right font-semibold tabular text-red-700">{formatAmounts(debtor.owed).map(line => <div key={line}>{line}</div>)}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="premium-card p-4">
            <h2 className="text-[15px] font-semibold text-ink">Cargo waiting {LONG_WAIT_DAYS}+ days</h2>
            {kpis.waitingLong.length === 0 ? <p className="mt-3 text-sm text-slate-500">No cargo has been waiting that long.</p> : (
              <ul className="mt-2 max-h-72 divide-y divide-slate-100 overflow-y-auto">
                {kpis.waitingLong.slice(0, 20).map(({ shipment, days }) => (
                  <li key={shipment.id}>
                    <button type="button" onClick={() => onNavigate('shipment-detail', shipment.id)} className="flex w-full items-center justify-between gap-3 py-2 text-left text-sm hover:bg-slate-50">
                      <span className="min-w-0">
                        <span className="block font-mono text-xs font-semibold text-navy-700">{shipment.trackingNumber}</span>
                        <span className="block truncate text-xs text-slate-500">{STATUS_LABELS[shipment.status]} · {customers.find(c => c.id === shipment.customerId)?.company || shipment.customerNameSnapshot || ''}</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">{days} days</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

    </div>
  )
}

function formatAmounts(amounts: AmountByCurrency): string[] {
  return (['USD', 'TZS', 'AED'] as Currency[])
    .filter(currency => (amounts[currency] ?? 0) !== 0)
    .map(currency => formatAmount(amounts[currency] ?? 0, currency))
}

function monthLabel(day: string): string {
  const date = new Date(`${day.slice(0, 7)}-01T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? 'this month' : date.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })
}

function MoneyCard({ title, amounts, empty, tone }: { title: string; amounts: AmountByCurrency; empty: string; tone: string }) {
  const lines = formatAmounts(amounts)
  return (
    <div className="metric-card hc-kpi">
      <div className="k">{title}</div>
      {lines.length === 0
        ? <div className="mt-2 text-sm text-slate-400">{empty}</div>
        : <div className={`mt-1 space-y-0.5 text-xl font-bold tabular ${tone}`}>{lines.map(line => <div key={line}>{line}</div>)}</div>}
      <div className="s">Each currency is shown on its own</div>
    </div>
  )
}

function KpiCard({ value, label, trend, alert }: { value: string | number; label: string; trend: string; alert?: boolean }) {
  return (
    <div className="metric-card hc-kpi">
      <div className="k">{label}</div>
      <div className={`v ${alert ? 'text-red-600' : 'text-ink'}`}>{value}</div>
      <div className="s">{trend}</div>
    </div>
  )
}

const PlusIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
const SearchIconSm = ({ className = 'size-4' }: { className?: string }) => <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
const ReceiptIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
const ListIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>
const ScanIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7V5a1 1 0 011-1h2m10 0h2a1 1 0 011 1v2M4 17v2a1 1 0 001 1h2m10 0h2a1 1 0 001-1v-2M8 8h3v3H8V8zm5 0h3v3h-3V8zm-5 5h3v3H8v-3zm5 0h1m2 0h1v3h-3v-1" /></svg>
const UsersIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" /></svg>
const WarehouseIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 21V10l9-6 9 6v11M3 21h18M9 21v-6a3 3 0 016 0v6" /></svg>
const PIPE_COLORS: Record<ShipmentStatus, string> = {
  CREATED: '#94a3b8',
  RECEIVED: '#2463b8',
  PROCESSING: '#4f46e5',
  READY_FOR_PACKING: '#ca8a04',
  PACKED: '#6a48b8',
  DISPATCHED: '#ea580c',
  ON_TRANSIT: '#1f6f95',
  IN_CUSTOMS: '#a2561a',
  CUSTOMS_CLEARED: '#9333ea',
  ARRIVED: '#16777a',
  READY_FOR_DELIVERY: '#0d9488',
  OUT_FOR_DELIVERY: '#0891b2',
  DELIVERED: '#1d8a55',
}
