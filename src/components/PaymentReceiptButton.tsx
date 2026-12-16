import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'
import type { PaymentRecord } from '../types'
import { useAppStore } from '../store/useAppStore'
import { useAuthStore } from '../store/useAuthStore'
import { supabase } from '../lib/supabase'
import { formatFileSize, isImageReceipt, PAYMENT_RECEIPT_ACCEPT, PAYMENT_RECEIPT_BUCKET, receiptFileError } from '../lib/paymentReceipt'
import Modal from './Modal'
import ConfirmDialog from './ConfirmDialog'
import { PaperclipIcon } from './ReceiptFilePicker'

/**
 * "Receipt" on a payment row: view and download the proof of payment, or
 * attach one later. Files come from the private bucket through the signed-in
 * staff session, never a public URL. Only an Admin can replace or remove one.
 */
export default function PaymentReceiptButton({ payment, compact = false }: { payment: PaymentRecord; compact?: boolean }) {
  const { attachPaymentReceipt, removePaymentReceipt } = useAppStore()
  const isAdmin = useAuthStore(state => state.currentUser?.role === 'Admin')
  const [open, setOpen] = useState(false)
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const receipt = payment.receipt

  useEffect(() => {
    if (!open || !receipt) return
    let cancelled = false
    let url: string | null = null
    setLoading(true)
    supabase.storage.from(PAYMENT_RECEIPT_BUCKET).download(receipt.storagePath).then(({ data, error }) => {
      if (cancelled) return
      setLoading(false)
      if (error || !data) { toast.error('The receipt could not be loaded.'); return }
      url = URL.createObjectURL(data)
      setObjectUrl(url)
    })
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); setObjectUrl(null) }
  }, [open, receipt?.storagePath])

  async function openSigned() {
    if (!receipt) return
    const { data, error } = await supabase.storage.from(PAYMENT_RECEIPT_BUCKET).createSignedUrl(receipt.storagePath, 60, { download: receipt.fileName })
    if (error || !data?.signedUrl) { toast.error('The download link could not be created.'); return }
    window.open(data.signedUrl, '_blank', 'noopener')
  }

  async function upload(file: File | undefined) {
    if (!file) return
    const problem = receiptFileError(file)
    if (problem) { toast.error(problem); return }
    setBusy(true)
    try {
      await attachPaymentReceipt(payment.id, file)
      toast.success('Receipt attached.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The receipt could not be attached.')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    try {
      await removePaymentReceipt(payment.id)
      toast.success('Receipt removed.')
      setConfirmRemove(false)
      setOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The receipt could not be removed.')
    } finally {
      setBusy(false)
    }
  }

  const picker = <input ref={fileInput} type="file" accept={PAYMENT_RECEIPT_ACCEPT} className="hidden" onChange={event => { void upload(event.target.files?.[0]); event.target.value = '' }} />
  const buttonClass = compact
    ? 'inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded px-2 text-[11px] font-semibold'
    : 'secondary-button min-h-11 gap-1.5'

  if (!receipt) {
    return (
      <>
        {picker}
        <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} title="Attach proof of payment"
          className={`${buttonClass} text-slate-500 hover:bg-slate-50 disabled:opacity-50`}>
          <PaperclipIcon /> {busy ? 'Uploading…' : 'Attach receipt'}
        </button>
      </>
    )
  }

  const isImage = isImageReceipt(receipt.mimeType)
  return (
    <>
      {picker}
      <button type="button" onClick={() => setOpen(true)} title="View proof of payment"
        className={`${buttonClass} text-emerald-700 hover:bg-emerald-50`}>
        <PaperclipIcon /> Receipt
      </button>
      {createPortal(<>
      <Modal open={open} onClose={() => setOpen(false)} title={`Proof of Payment — ${payment.receiptNumber}`} width="max-w-2xl">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span className="truncate font-semibold text-slate-700">{receipt.fileName}</span>
            <span>{formatFileSize(receipt.sizeBytes)} · added by {receipt.uploadedByName} · {new Date(receipt.uploadedAt).toLocaleString()}</span>
          </div>
          <div className="flex min-h-48 items-center justify-center rounded-lg border border-slate-200 bg-slate-50">
            {loading && <span className="text-sm text-slate-400">Loading…</span>}
            {!loading && objectUrl && isImage && <img src={objectUrl} alt={`Receipt for ${payment.receiptNumber}`} className="max-h-[60dvh] w-auto object-contain" />}
            {!loading && objectUrl && !isImage && <iframe src={objectUrl} title={`Receipt for ${payment.receiptNumber}`} className="h-[60dvh] w-full rounded-lg bg-white" />}
          </div>
          <div className="flex flex-wrap gap-2">
            {objectUrl && <a href={objectUrl} download={receipt.fileName} className="primary-button min-h-11 flex-1 justify-center">Download</a>}
            <button type="button" onClick={() => void openSigned()} className="secondary-button min-h-11 flex-1">Open in new tab</button>
            {isAdmin && <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className="secondary-button min-h-11">Replace</button>}
            {isAdmin && <button type="button" disabled={busy} onClick={() => setConfirmRemove(true)} className="min-h-11 rounded-lg border border-red-200 px-3 text-sm font-semibold text-red-600 hover:bg-red-50">Remove</button>}
          </div>
        </div>
      </Modal>
      <ConfirmDialog open={confirmRemove} title="Remove this receipt?" message="The proof of payment will no longer be linked to this payment. The payment itself is not changed." confirmLabel="Remove" danger busy={busy}
        onConfirm={() => void remove()} onCancel={() => setConfirmRemove(false)} />
      </>, document.body)}
    </>
  )
}
