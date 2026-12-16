import { useEffect, useMemo, useRef } from 'react'
import { formatFileSize, isImageReceipt, PAYMENT_RECEIPT_ACCEPT, receiptFileError, receiptMimeType } from '../lib/paymentReceipt'

interface Props {
  file: File | null
  onChange: (file: File | null) => void
  error?: string
  onError: (message: string) => void
  disabled?: boolean
}

/**
 * Optional proof of payment: pick a JPG, PNG or PDF from the device (or take
 * a photo on a phone), see a preview, replace or remove it before saving.
 */
export default function ReceiptFilePicker({ file, onChange, error, onError, disabled }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const mimeType = file ? receiptMimeType(file) ?? '' : ''
  const previewUrl = useMemo(() => (file && isImageReceipt(mimeType) ? URL.createObjectURL(file) : null), [file, mimeType])
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])

  function pick(selected: File | undefined) {
    if (!selected) return
    const problem = receiptFileError(selected)
    if (problem) { onError(problem); return }
    onError('')
    onChange(selected)
  }

  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-slate-500">Proof of Payment / Receipt <span className="font-normal text-slate-400">(optional · JPG, PNG or PDF · max 5 MB)</span></label>
      <input ref={input} type="file" accept={PAYMENT_RECEIPT_ACCEPT} className="hidden" disabled={disabled} data-testid="payment-receipt-input"
        onChange={event => { pick(event.target.files?.[0]); event.target.value = '' }} />
      {!file ? (
        <button type="button" disabled={disabled} onClick={() => input.current?.click()}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 text-sm text-slate-600 hover:border-navy-300 hover:bg-navy-50 disabled:opacity-50">
          <PaperclipIcon /> Attach receipt
        </button>
      ) : (
        <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-2">
          {previewUrl
            ? <img src={previewUrl} alt="Receipt preview" className="size-16 flex-shrink-0 rounded-md border border-slate-200 bg-white object-cover" />
            : <div className="flex size-16 flex-shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-[10px] font-bold text-red-600">PDF</div>}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-slate-800">{file.name}</div>
            <div className="text-xs text-slate-500">{formatFileSize(file.size)}</div>
            <div className="mt-1 flex gap-2">
              <button type="button" disabled={disabled} onClick={() => input.current?.click()} className="text-xs font-semibold text-navy-700 hover:underline">Replace</button>
              <button type="button" disabled={disabled} onClick={() => { onChange(null); onError('') }} className="text-xs font-semibold text-red-600 hover:underline">Remove</button>
            </div>
          </div>
        </div>
      )}
      {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
    </div>
  )
}

export const PaperclipIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
