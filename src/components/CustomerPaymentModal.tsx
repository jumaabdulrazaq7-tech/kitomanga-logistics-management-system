import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import Modal from './Modal'
import ReceiptFilePicker from './ReceiptFilePicker'
import { useAppStore } from '../store/useAppStore'
import { businessToday } from '../lib/businessDate'
import { noteWithReference } from '../lib/paymentReceipt'
import { allocateOldestFirst } from '../lib/customerAccount'
import { buildDocuments, downloadBlob, mergePdfs } from '../lib/documentBundle'
import { paymentReceiptDocument } from '../lib/shareableDocuments'
import { formatAmount, paymentMethodOptions } from '../types'
import type { CombinedInvoice, Currency, Customer, CustomerPaymentResult } from '../types'
import type { CustomerShipmentRow } from '../lib/customerAccount'

interface Props {
  open: boolean
  onClose: () => void
  customer: Customer
  /** The customer's shipment rows from customerAccountSummary(). */
  rows: CustomerShipmentRow[]
  /** Shows the joined receipts PDF in the profile's viewer. */
  onShowPdf: (blob: Blob, title: string, fileName: string) => void
  /** Pay this combined invoice: only its shipments, in its currency. */
  combinedInvoice?: CombinedInvoice | null
}

const CURRENCY_ORDER: Currency[] = ['USD', 'TZS', 'AED']

/**
 * "Pay full balance": one payment from the customer, spread over all of their
 * unpaid invoices in one currency, oldest first. The server does the split in
 * one transaction (record_customer_payment) and writes one receipt per invoice.
 */
export default function CustomerPaymentModal({ open, onClose, customer, rows, onShowPdf, combinedInvoice }: Props) {
  const { settings, addCustomerPayment, payCombinedInvoice, attachPaymentReceipt, shipments, getPaymentsForShipment, getExtraChargesForShipment } = useAppStore()

  /** Unpaid, posted invoices per currency, oldest first, as the server will pay them. */
  const openByCurrency = useMemo(() => {
    const result: Partial<Record<Currency, CustomerShipmentRow[]>> = {}
    const onInvoice = combinedInvoice ? new Set(combinedInvoice.shipmentIds) : null
    const payable = rows
      .filter(row => !row.voided && row.shipment.accountingJournalEntryId && row.financial.balance > 0.005)
      .filter(row => !onInvoice || (onInvoice.has(row.shipment.id) && row.currency === combinedInvoice!.currency))
      .sort((a, b) => a.shipment.createdAt.localeCompare(b.shipment.createdAt) || a.shipment.id.localeCompare(b.shipment.id))
    for (const row of payable) (result[row.currency] ??= []).push(row)
    return result
  }, [rows, combinedInvoice])
  const currencies = CURRENCY_ORDER.filter(currency => openByCurrency[currency]?.length)

  const [currency, setCurrency] = useState<Currency | ''>(currencies[0] ?? '')
  const activeCurrency = currency && openByCurrency[currency]?.length ? currency : currencies[0]
  const openRows = activeCurrency ? openByCurrency[activeCurrency] ?? [] : []
  const outstanding = Math.round(openRows.reduce((sum, row) => sum + row.financial.balance, 0) * 100) / 100

  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('Bank Transfer')
  const [date, setDate] = useState(businessToday())
  const [note, setNote] = useState('')
  const [reference, setReference] = useState('')
  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [attemptKey, setAttemptKey] = useState(() => crypto.randomUUID())
  const [result, setResult] = useState<CustomerPaymentResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const typed = amount.trim() === '' ? outstanding : Number(amount)
  const plan = useMemo(() => allocateOldestFirst(openRows.map(row => row.financial.balance), Number.isFinite(typed) ? typed : 0), [openRows, typed])

  function close() {
    if (saving) return
    setResult(null)
    setAmount(''); setNote(''); setReference(''); setReceiptFile(null); setReceiptError(''); setError('')
    setAttemptKey(crypto.randomUUID())
    onClose()
  }

  function pickCurrency(next: Currency) {
    setCurrency(next)
    setAmount('')
    setError('')
    setAttemptKey(crypto.randomUUID())
  }

  async function save() {
    if (!activeCurrency || saving) return
    const value = Math.round(typed * 100) / 100
    if (!Number.isFinite(value) || value <= 0) { setError('Enter an amount greater than zero.'); return }
    if (value > outstanding + 0.01) { setError(`The most this customer owes is ${formatAmount(outstanding, activeCurrency)}.`); return }
    if (!date) { setError('Choose the payment date.'); return }
    setError('')
    setSaving(true)
    try {
      const saved = combinedInvoice
        ? await payCombinedInvoice({
          combinedInvoiceId: combinedInvoice.id, amount: value, method, date,
          note: noteWithReference(note, reference), idempotencyKey: attemptKey,
        })
        : await addCustomerPayment({
          customerId: customer.id, amount: value, currency: activeCurrency, method, date,
          note: noteWithReference(note, reference), idempotencyKey: attemptKey,
        })
      toast.success(`${saved.allocations.length} receipt${saved.allocations.length === 1 ? '' : 's'} recorded: ${formatAmount(saved.amount, saved.currency)}`)
      if (receiptFile) {
        let failed = 0
        for (const row of saved.allocations) {
          try { await attachPaymentReceipt(row.payment.id, receiptFile) } catch { failed += 1 }
        }
        if (failed) toast.error(`The payment was saved, but the proof of payment was not attached to ${failed} receipt${failed === 1 ? '' : 's'}. Use “Attach receipt” on those payments.`, { duration: 8000 })
        else toast.success('Proof of payment attached to every receipt.')
      }
      setResult(saved)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The payment could not be recorded.')
    } finally {
      setSaving(false)
    }
  }

  async function receiptsPdf(): Promise<{ blob: Blob; fileName: string } | null> {
    if (!result) return null
    const documents = result.allocations.flatMap(row => {
      const shipment = shipments.find(candidate => candidate.id === row.shipmentId)
      return shipment ? [paymentReceiptDocument(row.payment, shipment, customer, settings, getPaymentsForShipment(shipment.id), getExtraChargesForShipment(shipment.id))] : []
    })
    if (!documents.length) return null
    const blobs = await buildDocuments(documents, (done, total) => setBusy(`Preparing ${Math.min(done + 1, total)} of ${total}…`))
    const blob = blobs.length === 1 ? blobs[0] : await mergePdfs(blobs)
    const name = (customer.customerCode || customer.name || 'customer').replace(/[^\w-]+/g, '_')
    return { blob, fileName: documents.length === 1 ? documents[0].fileName : `Receipts_${name}_${date}.pdf` }
  }

  async function showReceipts(download: boolean) {
    try {
      const pdf = await receiptsPdf()
      if (!pdf) { toast.error('The receipts could not be prepared.'); return }
      if (download) downloadBlob(pdf.blob, pdf.fileName)
      else { onShowPdf(pdf.blob, `Receipts · ${customer.company || customer.name}`, pdf.fileName); close() }
    } catch (pdfError) {
      toast.error(pdfError instanceof Error ? pdfError.message : 'The receipts could not be prepared.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal open={open} onClose={close} title={result ? 'Payment recorded' : combinedInvoice ? `Pay ${combinedInvoice.invoiceNumber}` : 'Pay customer balance'} width="max-w-xl">
      {result ? (
        <div className="space-y-4" data-testid="customer-payment-result">
          <p className="text-sm text-slate-600">
            {formatAmount(result.amount, result.currency)} was split over {result.allocations.length} invoice{result.allocations.length === 1 ? '' : 's'}.
            {combinedInvoice
              ? (result.outstandingAfter > 0.005 ? ` Still owed on ${combinedInvoice.invoiceNumber}: ${formatAmount(result.outstandingAfter, result.currency)}.` : ` ${combinedInvoice.invoiceNumber} is now fully paid.`)
              : (result.outstandingAfter > 0.005 ? ` Still owed in ${result.currency}: ${formatAmount(result.outstandingAfter, result.currency)}.` : ` Nothing is owed in ${result.currency} now.`)}
          </p>
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {result.allocations.map(row => (
              <li key={row.payment.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <div className="font-mono text-xs font-bold text-navy-700">{row.payment.receiptNumber}</div>
                  <div className="truncate text-xs text-slate-500">{row.invoiceNumber || row.trackingNumber} · {row.trackingNumber}</div>
                </div>
                <div className="text-right">
                  <div className="font-semibold tabular text-emerald-700">{formatAmount(row.amount, result.currency)}</div>
                  <div className="text-[11px] text-slate-400">{row.amount + 0.005 >= row.balanceBefore ? 'Fully paid' : `Left: ${formatAmount(row.balanceBefore - row.amount, result.currency)}`}</div>
                </div>
              </li>
            ))}
          </ul>
          {busy && <p className="text-xs text-slate-500" role="status">{busy}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <button type="button" onClick={close} disabled={!!busy} className="secondary-button min-h-11 flex-1">Done</button>
            <button type="button" onClick={() => void showReceipts(true)} disabled={!!busy} className="secondary-button min-h-11 flex-1">Download receipts</button>
            <button type="button" onClick={() => void showReceipts(false)} disabled={!!busy} className="primary-button min-h-11 flex-1">View receipts</button>
          </div>
        </div>
      ) : !activeCurrency ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">{combinedInvoice ? 'Everything on this combined invoice is paid.' : 'This customer has no unpaid invoices.'}</p>
          <button type="button" onClick={close} className="secondary-button min-h-11 w-full">Close</button>
        </div>
      ) : (
        <div className="space-y-3">
          {currencies.length > 1 && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Currency</label>
              <div className="flex flex-wrap gap-1.5">
                {currencies.map(option => (
                  <button key={option} type="button" onClick={() => pickCurrency(option)}
                    className={`min-h-10 rounded-lg px-3 text-xs font-semibold ${option === activeCurrency ? 'text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                    style={option === activeCurrency ? { backgroundColor: 'var(--kml-navy)' } : undefined}>
                    {option} · {formatAmount(openByCurrency[option]!.reduce((sum, row) => sum + row.financial.balance, 0), option)}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-slate-400">Each currency is paid separately, because invoices are paid in their own currency.</p>
            </div>
          )}

          <div className="rounded-lg border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-500">
              <span>{openRows.length} unpaid invoice{openRows.length === 1 ? '' : 's'} (oldest paid first)</span>
              <span>Total owed: <span className="text-red-600">{formatAmount(outstanding, activeCurrency)}</span></span>
            </div>
            <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto" data-testid="customer-payment-invoices">
              {openRows.map((row, index) => {
                const part = plan[index] ?? 0
                return (
                  <li key={row.shipment.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono font-bold text-navy-700">{row.shipment.invoiceNumber || row.shipment.trackingNumber}</div>
                      <div className="truncate text-slate-500">{row.shipment.trackingNumber} · {row.shipment.createdAt.slice(0, 10)} · owes {formatAmount(row.financial.balance, activeCurrency)}</div>
                    </div>
                    <div className={`shrink-0 text-right font-semibold tabular ${part > 0 ? 'text-emerald-700' : 'text-slate-300'}`}>
                      {part > 0 ? `Pays ${formatAmount(part, activeCurrency)}` : 'Not paid now'}
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Amount received</label>
            <input value={amount} onChange={event => { setAmount(event.target.value); setError('') }} type="number" min="0" step="0.01" inputMode="decimal"
              placeholder={`Full balance: ${formatAmount(outstanding, activeCurrency)}`} className="form-input" aria-label="Amount received" />
            <p className="mt-1 text-[11px] text-slate-400">Leave empty to pay the full balance. A smaller amount pays the oldest invoices first.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Method</label>
              <select value={method} onChange={event => setMethod(event.target.value)} className="form-input">
                {paymentMethodOptions(settings).map(option => <option key={option} value={option}>{option}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Date</label>
              <input type="date" value={date} onChange={event => setDate(event.target.value)} className="form-input" />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Note</label>
            <input value={note} onChange={event => setNote(event.target.value)} placeholder="Optional note" className="form-input" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Transaction Reference</label>
            <input value={reference} onChange={event => setReference(event.target.value)} placeholder="Optional, e.g. M-Pesa or bank reference" className="form-input" />
          </div>
          <ReceiptFilePicker file={receiptFile} onChange={setReceiptFile} error={receiptError} onError={setReceiptError} disabled={saving} />
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-600" role="alert">{error}</p>}
          <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row">
            <button type="button" onClick={close} disabled={saving} className="secondary-button min-h-11 flex-1">Cancel</button>
            <button type="button" onClick={() => void save()} disabled={saving} className="min-h-11 flex-1 rounded-lg bg-cargo-500 text-sm font-semibold text-white disabled:opacity-50">
              {saving ? 'Recording…' : `Record ${formatAmount(Number.isFinite(typed) && typed > 0 ? typed : 0, activeCurrency)}`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
