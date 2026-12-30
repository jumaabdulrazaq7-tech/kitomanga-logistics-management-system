import { useState } from 'react'
import toast from 'react-hot-toast'
import BrandLogo from '../components/BrandLogo'
import PaymentReceiptButton from '../components/PaymentReceiptButton'
import ReceiptFilePicker from '../components/ReceiptFilePicker'
import { moneyReceived } from '../lib/customerAccount'
import { useAppStore } from '../store/useAppStore'
import { formatAmount } from '../types'

/**
 * Where the link from ChatGPT or Claude leads (<app>/?attach=<receipt numbers>):
 * one picture or PDF for a payment that was just recorded. Staff sign-in needed.
 */
export default function AttachPaymentPhoto({ receipts }: { receipts: string[] }) {
  const { payments, shipments, customers, attachPaymentReceipt } = useAppStore()
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const found = payments.filter(payment => receipts.includes(payment.receiptNumber.toUpperCase()))
  const missing = found.filter(payment => !payment.receipt)

  async function save() {
    if (!file || saving) return
    setSaving(true)
    try {
      // One payment over several invoices has a receipt for each; all get the same picture.
      for (const payment of missing) await attachPaymentReceipt(payment.id, file)
      toast.success('Photo attached.')
      setFile(null)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The receipt could not be attached.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="border-b border-white/10 bg-navy-950">
        <div className="mx-auto flex max-w-lg items-center gap-3 px-4 py-4">
          <div className="flex h-10 items-center rounded-lg bg-white px-2"><BrandLogo className="h-8" priority /></div>
        </div>
      </header>
      <main className="mx-auto max-w-lg px-4 py-8">
        <section className="premium-card p-5">
          <h1 className="text-lg font-bold text-slate-900">Attach a payment photo</h1>
          {!found.length && <p role="alert" className="mt-2 text-sm text-slate-600">This payment was not found.</p>}
          <ul className="mt-3 divide-y divide-slate-100">
            {found.map(payment => {
              const customerId = payment.customerId ?? shipments.find(shipment => shipment.id === payment.shipmentId)?.customerId
              const customer = customers.find(candidate => candidate.id === customerId)
              const money = moneyReceived(payment) ?? payment
              return (
                <li key={payment.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0"><div className="font-mono font-bold text-navy-700">{payment.receiptNumber}</div><div translate="no" className="truncate text-slate-600">{customer?.company || customer?.name}</div></div>
                  <div className="text-right"><div className="font-bold text-emerald-700">{formatAmount(money.amount, money.currency)}</div>{payment.receipt && <PaymentReceiptButton payment={payment} />}</div>
                </li>
              )
            })}
          </ul>
          {missing.length > 0 && (
            <div className="mt-4">
              <ReceiptFilePicker file={file} onChange={setFile} error={error} onError={setError} disabled={saving} />
              <button type="button" disabled={!file || saving} onClick={() => void save()} className="primary-button mt-3 min-h-11 w-full justify-center disabled:opacity-50">{saving ? 'Saving…' : 'Save photo'}</button>
            </div>
          )}
          {found.length > 0 && !missing.length && <p role="status" className="mt-3 text-sm font-semibold text-emerald-700">The photo is saved. You can close this page.</p>}
          <a href="/" className="mt-4 inline-flex min-h-11 items-center text-sm font-semibold text-navy-700 hover:underline">Open the app</a>
        </section>
      </main>
    </div>
  )
}
