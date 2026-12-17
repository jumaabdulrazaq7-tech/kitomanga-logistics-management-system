import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import Modal from './Modal'
import { useAppStore } from '../store/useAppStore'
import { getBusinessTimeZone } from '../lib/businessDate'
import { whatsappNumber } from '../lib/whatsapp'
import { createDocumentShare } from '../lib/documentShare'
import type { ShareableDocument } from '../lib/documentShare'
import { bulkLinksBlock, bulkShareEmailMessage, bulkShareEmailSubject, bulkShareWhatsappMessage, fillLinks, isValidEmail, LINKS_PLACEHOLDER, SHARE_EXPIRY_CHOICES } from '../lib/documentShareText'
import type { BulkShareItem, ShareChannel } from '../lib/documentShareText'

interface Props {
  open: boolean
  onClose: () => void
  documents: ShareableDocument[]
  customerName?: string
  phone?: string
  email?: string
}

type Tab = 'whatsapp' | 'email' | 'link'

/**
 * Sends several documents to a customer in ONE message: each document gets
 * its own secure, expiring link (each one is recorded and can be revoked from
 * that document's Share window), and all links go into a single WhatsApp
 * message, email or copied text.
 */
export default function BulkShareDialog({ open, onClose, documents, customerName, phone: initialPhone, email: initialEmail }: Props) {
  const settings = useAppStore(state => state.settings)
  const [tab, setTab] = useState<Tab>('whatsapp')
  const [hours, setHours] = useState(settings.documentShareExpiryHours || 72)
  const [phone, setPhone] = useState(initialPhone ?? '')
  const [email, setEmail] = useState(initialEmail ?? '')
  const [subject, setSubject] = useState('')
  const [waMessage, setWaMessage] = useState('')
  const [emailMessage, setEmailMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const [result, setResult] = useState<{ text: string; href?: string } | null>(null)

  useEffect(() => {
    if (!open) return
    setTab('whatsapp')
    setHours(settings.documentShareExpiryHours || 72)
    setPhone(initialPhone ?? '')
    setEmail(initialEmail ?? '')
    setResult(null)
  }, [open])

  useEffect(() => {
    if (!open) return
    const expiresAt = new Date(Date.now() + hours * 3600_000).toISOString()
    const input = { companyName: settings.companyName, customerName, count: documents.length, expiresAt, timeZone: getBusinessTimeZone() }
    setWaMessage(bulkShareWhatsappMessage(input))
    setEmailMessage(bulkShareEmailMessage(input))
    setSubject(bulkShareEmailSubject(input))
  }, [open, hours, documents.length, customerName, settings.companyName])

  const phoneDigits = whatsappNumber(phone)

  /** One secure link per document, made one after the other. */
  async function makeLinks(channel: ShareChannel, recipient: string | null): Promise<BulkShareItem[]> {
    const items: BulkShareItem[] = []
    for (const [index, document] of documents.entries()) {
      setProgress(`Preparing ${index + 1} of ${documents.length}: ${document.title}`)
      const share = await createDocumentShare(document, channel, recipient, hours)
      items.push({ type: document.type, number: document.number, link: share.url })
    }
    setProgress(null)
    return items
  }

  async function sendWhatsapp() {
    if (!phoneDigits) { toast.error('Enter a phone number with its country code, e.g. +255 7xx xxx xxx.'); return }
    // Open the window during the click, so the browser does not block it after the uploads.
    const popup = window.open('', '_blank')
    setBusy(true)
    try {
      const items = await makeLinks('WHATSAPP', `+${phoneDigits}`)
      const text = fillLinks(waMessage, bulkLinksBlock(items, 'sw'))
      const href = `https://wa.me/${phoneDigits}?text=${encodeURIComponent(text)}`
      if (popup) popup.location.href = href
      else window.location.href = href
      setResult({ text, href })
      toast.success(`WhatsApp opened with ${items.length} secure link${items.length === 1 ? '' : 's'}.`)
    } catch (error) {
      popup?.close()
      toast.error(error instanceof Error ? error.message : 'The documents could not be shared.')
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  async function sendEmail() {
    if (!isValidEmail(email)) { toast.error('Enter a valid email address.'); return }
    setBusy(true)
    try {
      const items = await makeLinks('EMAIL', email.trim())
      const body = fillLinks(emailMessage, bulkLinksBlock(items, 'en'))
      const href = `mailto:${encodeURIComponent(email.trim())}?subject=${encodeURIComponent(subject.trim())}&body=${encodeURIComponent(body)}`
      window.location.href = href
      setResult({ text: body, href })
      toast.success('Your email app opened with the secure links.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The documents could not be shared.')
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  async function copyLinks() {
    setBusy(true)
    try {
      const items = await makeLinks('LINK', null)
      const text = fillLinks(waMessage, bulkLinksBlock(items, 'sw'))
      setResult({ text })
      try { await navigator.clipboard.writeText(text); toast.success('Message with all links copied.') } catch { toast.success('Links created. Copy them below.') }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The links could not be created.')
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  return (
    <Modal open={open} onClose={() => { if (!busy) onClose() }} title={`Send ${documents.length} document${documents.length === 1 ? '' : 's'}`} width="max-w-xl">
      <div className="space-y-4">
        <ul className="max-h-36 space-y-1 overflow-y-auto rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700" data-testid="bulk-share-list">
          {documents.map(document => <li key={document.key} className="truncate">• {document.title}</li>)}
        </ul>

        <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1" role="tablist">
          {([['whatsapp', 'WhatsApp'], ['email', 'Email'], ['link', 'Copy links']] as const).map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => { setTab(value); setResult(null) }} disabled={busy}
              className={`flex min-h-10 items-center justify-center rounded-lg text-xs font-semibold ${tab === value ? 'bg-white text-navy-800 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
              {label}
            </button>
          ))}
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Links work for</label>
          <select value={hours} onChange={event => setHours(Number(event.target.value))} disabled={busy} className="form-input">
            {[...new Set([settings.documentShareExpiryHours || 72, ...SHARE_EXPIRY_CHOICES.map(choice => choice.hours)])].sort((a, b) => a - b).map(value => (
              <option key={value} value={value}>{SHARE_EXPIRY_CHOICES.find(choice => choice.hours === value)?.label ?? `${value} hours`}{value === (settings.documentShareExpiryHours || 72) ? ' (default)' : ''}</option>
            ))}
          </select>
        </div>

        {tab === 'whatsapp' && (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">WhatsApp number <span className="text-red-500">*</span></label>
              <input type="tel" value={phone} onChange={event => setPhone(event.target.value)} placeholder="+255 7xx xxx xxx" disabled={busy} className="form-input" />
              <p className="mt-1 text-[11px] text-slate-500">{phoneDigits ? `Will open a chat with +${phoneDigits}.` : 'Local numbers (07…) get +255 automatically; other countries need their country code.'}</p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Message</label>
              <textarea value={waMessage} onChange={event => setWaMessage(event.target.value)} rows={7} disabled={busy} className="form-input resize-y text-sm" />
              <p className="mt-1 text-[11px] text-slate-500">{LINKS_PLACEHOLDER} is replaced with one secure link per document. Nothing is sent until you press Send in WhatsApp.</p>
            </div>
            <button type="button" onClick={() => void sendWhatsapp()} disabled={busy} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
              {busy ? 'Preparing…' : 'Open WhatsApp'}
            </button>
          </div>
        )}

        {tab === 'email' && (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">To <span className="text-red-500">*</span></label>
              <input type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="customer@example.com" disabled={busy} className="form-input" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Subject</label>
              <input value={subject} onChange={event => setSubject(event.target.value)} disabled={busy} className="form-input" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Message</label>
              <textarea value={emailMessage} onChange={event => setEmailMessage(event.target.value)} rows={8} disabled={busy} className="form-input resize-y text-sm" />
              <p className="mt-1 text-[11px] text-slate-500">Opens your email app with one secure link per document. To attach the PDFs instead, use Download and attach the file.</p>
            </div>
            <button type="button" onClick={() => void sendEmail()} disabled={busy} className="primary-button min-h-11 w-full justify-center disabled:opacity-50">{busy ? 'Preparing…' : 'Open in my email app'}</button>
          </div>
        )}

        {tab === 'link' && (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">Creates one secure link per document and copies a message with all of them, ready to paste anywhere.</p>
            <button type="button" onClick={() => void copyLinks()} disabled={busy} className="primary-button min-h-11 w-full justify-center disabled:opacity-50">{busy ? 'Creating…' : 'Create & copy links'}</button>
          </div>
        )}

        {progress && <p className="text-xs text-slate-500" role="status">{progress}</p>}

        {result && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
            <div className="text-xs font-semibold text-emerald-800">Message with secure links</div>
            <textarea readOnly value={result.text} rows={6} className="form-input mt-1 bg-white font-mono text-[11px]" onFocus={event => event.target.select()} data-testid="bulk-share-result" />
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => { void navigator.clipboard.writeText(result.text).then(() => toast.success('Copied.'), () => toast.error('Copy failed. Select the text and copy it.')) }} className="secondary-button min-h-10">Copy</button>
              {result.href && <a href={result.href} target={result.href.startsWith('https:') ? '_blank' : undefined} rel="noreferrer" className="secondary-button min-h-10">Open again</a>}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
