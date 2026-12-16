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

  return (
    <div className="app-page space-y-4 sm:space-y-6">
      {/* Quick actions */}
      <div>
        <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-widest mb-3">Quick Actions</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <QuickAction icon={<PlusIcon />} label="Add Shipment" sub="Create new cargo entry" accent onClick={() => onNavigate('create-shipment')} />
          <QuickAction icon={<SearchIconSm />} label="Search Shipment" sub="Find by tracking # or customer" onClick={() => onNavigate('shipments')} />
          <QuickAction icon={<ReceiptIcon />} label="Record Payment" sub="Log payment against shipment" onClick={() => onNavigate('payments')} />
          <QuickAction icon={<ListIcon />} label="Create Packing List" sub="Bundle shipments for dispatch" onClick={() => onNavigate('packing-list')} />
        </div>
      </div>

      <ShipmentDraftsPanel onNavigate={onNavigate} limit={3} />

      <div className={`rounded-xl border p-4 flex flex-wrap items-center gap-4 ${todayFx ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'}`}>
        <div className="min-w-0 flex-1 basis-60">
          <div className="text-xs font-bold uppercase tracking-wide">Today's Exchange Rates</div>
          {todayFx ? <div className="text-sm mt-1">USD/TZS configured ✓ · USD/AED configured ✓</div> : applicableFx?.isCarryForward ? <div className="text-sm mt-1">Today's rates are missing. Using approved rates from {applicableFx.rate.rateDate}.</div> : <div className="text-sm mt-1 font-semibold">Today's exchange rates have not been configured.</div>}
        </div>
        {hasPermission(currentUser?.role, 'settings.edit', currentUser?.permissionsMode, currentUser?.permissions) && <button onClick={() => onNavigate('settings')} className="secondary-button">Update Rates</button>}
      </div>

      {/* KPI row */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard value={kpis.receivedToday} label="Received Today" trend={today} color="text-navy-600" bg="bg-navy-50" icon={<InboxIcon />} />
        <KpiCard value={kpis.waitingDispatch} label="Awaiting Dispatch" trend="Needs attention" color="text-amber-600" bg="bg-amber-50" icon={<ClockIcon />} />
        <KpiCard value={kpis.arrived} label="Arrived — Pending" trend="Ready / At port" color="text-emerald-600" bg="bg-emerald-50" icon={<AnchorIcon />} />
        <KpiCard
          value={kpis.outstandingCount}
          label="Unpaid Shipments"
          trend="Includes delivered cargo not yet paid for"
          color="text-red-600" bg="bg-red-50" icon={<AlertIcon />}
        />
      </div>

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
            <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-400">Customers who owe the most</h2>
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
            <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-400">Cargo waiting {LONG_WAIT_DAYS}+ days</h2>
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

      {/* Shipment lifecycle counts — each tile opens the independent Shipments module pre-filtered to that status */}
      <div>
        <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-widest mb-3">Shipments by Status</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7" aria-label="Shipment lifecycle counts">
          {STATUS_ORDER.map(status => (
            <button key={status} type="button" onClick={() => onViewShipmentsByStatus ? onViewShipmentsByStatus(status) : onNavigate('shipments')} className="rounded-xl border border-slate-200 bg-white p-3 text-left transition-colors hover:border-slate-300 hover:bg-slate-50">
              <div className="text-2xl font-bold text-slate-900">{kpis.byStatus[status]}</div>
              <div className="mt-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">{STATUS_LABELS[status]}</div>
            </button>
          ))}
        </div>
      </div>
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
    <div className="metric-card p-5">
      <div className="text-sm font-medium text-slate-700">{title}</div>
      {lines.length === 0
        ? <div className="mt-2 text-sm text-slate-400">{empty}</div>
        : <div className={`mt-1 space-y-0.5 text-xl font-bold tabular ${tone}`}>{lines.map(line => <div key={line}>{line}</div>)}</div>}
      <div className="mt-1 text-xs text-slate-400">Each currency is shown on its own</div>
    </div>
  )
}

function QuickAction({ icon, label, sub, accent, onClick }: { icon: React.ReactNode; label: string; sub: string; accent?: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={`premium-card premium-card-hover flex items-center gap-3 p-4 text-left active:translate-y-0 ${accent ? 'border-transparent text-white' : ''}`}
      style={accent ? { background: 'var(--kml-primary)' } : undefined}>
      <div className={`rounded-xl p-2.5 ${accent ? 'bg-white/15 text-white' : 'bg-navy-50 text-navy-600'}`}>{icon}</div>
      <div>
        <div className={`font-semibold text-sm ${accent ? 'text-white' : 'text-slate-800'}`}>{label}</div>
        <div className={`mt-0.5 text-xs ${accent ? 'text-white/75' : 'text-slate-400'}`}>{sub}</div>
      </div>
    </button>
  )
}

function KpiCard({ value, label, trend, color, bg, icon }: { value: string | number; label: string; trend: string; color: string; bg: string; icon: React.ReactNode }) {
  return (
    <div className="metric-card p-5">
      <div className="flex items-start justify-between">
        <div>
          <div className={`text-2xl font-bold tabular ${color}`}>{value}</div>
          <div className="text-sm font-medium text-slate-700 mt-0.5">{label}</div>
          <div className="text-xs text-slate-400 mt-1">{trend}</div>
        </div>
        <div className={`p-2 rounded-lg ${bg} ${color}`}>{icon}</div>
      </div>
    </div>
  )
}

const PlusIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
const SearchIconSm = ({ className = 'size-4' }: { className?: string }) => <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
const ReceiptIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
const ListIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>
const InboxIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" /></svg>
const ClockIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
const AnchorIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
const AlertIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
