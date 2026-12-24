import { chargeInInvoiceCurrency, emptyInvoiceCharge, INVOICE_CHARGE_TYPES, type InvoiceChargeLine } from '../lib/invoiceCharges'
import type { UsdRates } from '../lib/pricing'
import { CARGO_EXTRA_CHARGE_LABELS, formatAmount, type CargoExtraChargeType, type Currency } from '../types'

interface Props {
  lines: InvoiceChargeLine[]
  onChange: (lines: InvoiceChargeLine[]) => void
  invoiceCurrency: Currency
  rates: UsdRates
  disabled?: boolean
}

const CURRENCIES: Currency[] = ['USD', 'TZS', 'AED']

/** Editable list of other charges to bill on an invoice. */
export default function InvoiceChargeLines({ lines, onChange, invoiceCurrency, rates, disabled }: Props) {
  const update = (id: string, patch: Partial<InvoiceChargeLine>) => onChange(lines.map(line => line.id === id ? { ...line, ...patch } : line))
  return (
    <div className="space-y-3">
      {lines.map((line, index) => {
        const converted = line.currency !== invoiceCurrency ? chargeInInvoiceCurrency(line, invoiceCurrency, rates) : undefined
        return (
          <div key={line.id} className="grid grid-cols-2 items-end gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-12">
            <label className="col-span-2 block sm:col-span-6">
              <span className="form-label">Charge Type</span>
              <select aria-label={`Type of charge ${index + 1}`} disabled={disabled} value={line.chargeType} onChange={event => update(line.id, { chargeType: event.target.value as CargoExtraChargeType })} className="form-input">
                {INVOICE_CHARGE_TYPES.map(type => <option key={type} value={type}>{type === 'other' ? 'Other (write the name)' : CARGO_EXTRA_CHARGE_LABELS[type]}</option>)}
              </select>
            </label>
            {line.chargeType === 'other' && (
              <label className="col-span-2 block sm:col-span-6">
                <span className="form-label">Name on the invoice *</span>
                <input aria-label={`Name of charge ${index + 1}`} disabled={disabled} maxLength={80} value={line.label} onChange={event => update(line.id, { label: event.target.value })} className="form-input" placeholder="e.g. Transport, Customs clearance" />
              </label>
            )}
            <label className="col-span-1 block sm:col-span-5">
              <span className="form-label">Amount *</span>
              <input aria-label={`Amount of charge ${index + 1}`} disabled={disabled} inputMode="decimal" type="number" min="0.01" step="0.01" value={line.amount} onChange={event => update(line.id, { amount: event.target.value })} className="form-input" />
            </label>
            <label className="col-span-1 block sm:col-span-4">
              <span className="form-label">Currency</span>
              <select aria-label={`Currency of charge ${index + 1}`} disabled={disabled} value={line.currency} onChange={event => update(line.id, { currency: event.target.value as Currency })} className="form-input">
                {CURRENCIES.map(code => <option key={code}>{code}</option>)}
              </select>
            </label>
            <button type="button" disabled={disabled} aria-label={`Remove charge ${index + 1}`} onClick={() => onChange(lines.filter(other => other.id !== line.id))} className="col-span-2 min-h-11 rounded-lg border border-red-100 text-sm font-semibold text-red-600 hover:bg-red-50 sm:col-span-3">Remove</button>
            {converted !== undefined && <div className="col-span-2 text-xs text-slate-500 sm:col-span-12">{`On the invoice: ${formatAmount(converted, invoiceCurrency)}`}</div>}
          </div>
        )
      })}
      <button type="button" disabled={disabled} onClick={() => onChange([...lines, emptyInvoiceCharge(crypto.randomUUID(), invoiceCurrency)])} className="secondary-button">{lines.length ? '+ Add Another Charge' : '+ Add Charge'}</button>
    </div>
  )
}
