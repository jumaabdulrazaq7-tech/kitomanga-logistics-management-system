import { moneyReceived } from './customerAccount.ts'
import type { CargoExtraCharge, Currency, Customer, PaymentRecord, Shipment, ShipmentStatus } from '../types'
import { shipmentFinancialSummary } from './accounting.ts'
import { STATUS_ORDER } from '../types/index.ts'

const rank = (status: ShipmentStatus) => STATUS_ORDER.indexOf(status)
/** Still at the origin warehouse (Created … Packed). */
const isWaitingDispatch = (status: ShipmentStatus) => rank(status) >= 0 && rank(status) < rank('DISPATCHED')
/** Arrived at the destination office but not yet delivered. */
const isAtDestination = (status: ShipmentStatus) => rank(status) >= rank('ARRIVED') && status !== 'DELIVERED'

export type AmountByCurrency = Partial<Record<Currency, number>>

export interface Debtor {
  customerId: string
  name: string
  owed: AmountByCurrency
  shipmentCount: number
  /** Total owed converted to USD with each shipment's own rate, used only to rank debtors. */
  rankUsd: number
}

export interface WaitingCargo {
  shipment: Shipment
  days: number
}

export interface DashboardStats {
  receivedToday: number
  waitingDispatch: number
  arrived: number
  byStatus: Record<ShipmentStatus, number>
  outstandingCount: number
  outstanding: AmountByCurrency
  collectedToday: AmountByCurrency
  collectedThisMonth: AmountByCurrency
  topDebtors: Debtor[]
  waitingLong: WaitingCargo[]
}

const round = (value: number) => Math.round(value * 100) / 100
const add = (totals: AmountByCurrency, currency: Currency, amount: number) => {
  totals[currency] = round((totals[currency] ?? 0) + amount)
}

/** Whole days between two YYYY-MM-DD dates (b - a). */
export function daysBetween(a: string, b: string): number {
  const start = Date.parse(`${a.slice(0, 10)}T00:00:00Z`)
  const end = Date.parse(`${b.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(start) || Number.isNaN(end)) return 0
  return Math.round((end - start) / 86_400_000)
}

/** Converts an amount in the shipment's invoice currency to USD using that shipment's own rates. */
function toUsd(amount: number, currency: Currency, shipment: Shipment): number {
  if (currency === 'USD') return amount
  const rate = currency === 'TZS' ? shipment.usdToTzsRateUsed : shipment.usdToAedRateUsed
  return rate && rate > 0 ? amount / rate : 0
}

/** Cargo still in a warehouse (received, packed, or arrived but not collected) for at least this many days is listed. */
export const LONG_WAIT_DAYS = 14

export function dashboardStats(
  input: {
    shipments: Shipment[]
    customers: Customer[]
    payments: PaymentRecord[]
    extraCharges: CargoExtraCharge[]
    statuses: readonly ShipmentStatus[]
  },
  today: string,
): DashboardStats {
  const live = input.shipments.filter(shipment => !shipment.voidedAt)
  const customerName = new Map(input.customers.map(customer => [customer.id, customer.company || customer.name]))
  const chargesByShipment = new Map<string, CargoExtraCharge[]>()
  for (const charge of input.extraCharges) {
    if (charge.status !== 'ACTIVE') continue
    const list = chargesByShipment.get(charge.shipmentId) ?? []
    list.push(charge)
    chargesByShipment.set(charge.shipmentId, list)
  }

  const byStatus = Object.fromEntries(input.statuses.map(status => [status, 0])) as Record<ShipmentStatus, number>
  const outstanding: AmountByCurrency = {}
  const debtors = new Map<string, Debtor>()
  const waitingLong: WaitingCargo[] = []
  let outstandingCount = 0

  for (const shipment of live) {
    if (shipment.status in byStatus) byStatus[shipment.status] += 1
    const currency = shipment.invoiceCurrency ?? shipment.currency
    const { balance } = shipmentFinancialSummary(
      shipment.invoiceAmount ?? shipment.totalAmount,
      shipment.amountPaid,
      chargesByShipment.get(shipment.id) ?? [],
    )
    // A delivered shipment that is still unpaid is still money owed.
    if (balance > 0.005) {
      outstandingCount += 1
      add(outstanding, currency, balance)
      const key = shipment.customerId || `unknown:${shipment.id}`
      const debtor = debtors.get(key) ?? {
        customerId: shipment.customerId,
        name: customerName.get(shipment.customerId) || shipment.customerNameSnapshot || 'Unknown customer',
        owed: {}, shipmentCount: 0, rankUsd: 0,
      }
      add(debtor.owed, currency, balance)
      debtor.shipmentCount += 1
      debtor.rankUsd += toUsd(balance, currency, shipment)
      debtors.set(key, debtor)
    }
    const atDestination = isAtDestination(shipment.status)
    const waitingSince = atDestination ? (shipment.arrivedAt || shipment.updatedAt) : shipment.createdAt
    if ((isWaitingDispatch(shipment.status) || atDestination) && waitingSince) {
      const days = daysBetween(waitingSince, today)
      if (days >= LONG_WAIT_DAYS) waitingLong.push({ shipment, days })
    }
  }

  const collectedToday: AmountByCurrency = {}
  const collectedThisMonth: AmountByCurrency = {}
  const month = today.slice(0, 7)
  for (const payment of input.payments) {
    if (payment.status && payment.status !== 'POSTED') continue
    const money = moneyReceived(payment)
    if (!money) continue
    if (payment.date === today) add(collectedToday, money.currency, money.amount)
    if (payment.date.slice(0, 7) === month) add(collectedThisMonth, money.currency, money.amount)
  }

  return {
    receivedToday: live.filter(shipment => shipment.createdAt.slice(0, 10) === today).length,
    waitingDispatch: live.filter(shipment => isWaitingDispatch(shipment.status)).length,
    arrived: live.filter(shipment => isAtDestination(shipment.status)).length,
    byStatus,
    outstandingCount,
    outstanding,
    collectedToday,
    collectedThisMonth,
    topDebtors: [...debtors.values()].sort((a, b) => b.rankUsd - a.rankUsd).slice(0, 5),
    waitingLong: waitingLong.sort((a, b) => b.days - a.days),
  }
}
