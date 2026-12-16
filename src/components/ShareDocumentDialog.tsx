import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import Modal from './Modal'
import ConfirmDialog from './ConfirmDialog'
import { useAppStore } from '../store/useAppStore'
import { getBusinessTimeZone } from '../lib/businessDate'
import { whatsappNumber } from '../lib/whatsapp'
import { createDocumentShare, EmailNotConfiguredError, listDocumentShares, revokeDocumentShare, sendDocumentEmail } from '../lib/documentShare'
import type { ShareableDocument, ShareRecord } from '../lib/documentShare'
import { isValidEmail, SHARE_EXPIRY_CHOICES, shareEmailMessage, shareEmailSubject, shareWhatsappMessage } from '../lib/documentShareText'

interface Props {
  open: boolean
  onClose: () => void
  documents: ShareableDocument[]
  initialKey?: string
}

type Tab = 'email' | 'whatsapp' | 'link'
const LINK_PLACEHOLDER = '[secure link]'

/**
 * Share a document by email (PDF attached + secure link) or WhatsApp
 * (click-to-chat with a secure link). Links expire and can be revoked.
 */
export default function ShareDocumentDialog({ open, onClose, documents, initialKey }: Props) {
  const settings = useAppStore(state => state.settings)
  const customers = useAppStore(state => state.customers)
  const [key, setKey] = useState(initialKey ?? documents[0]?.key ?? '')
  const doc = documents.find(candidate => candidate.key === key) ?? documents[0]
  const [tab, setTab] = useState<Tab>('email')
  const [hours, setHours] = useState(settings.documentShareExpiryHours || 72)
  const [email, setEmail] = useState('')
  const [subject, setSubject] = useState('')
  const [emailMessage, setEmailMessage] = useState('')
  const [phone, setPhone] = useState('')
  const [waMessage, setWaMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [lastLink, setLastLink] = useState<string | null>(null)
  const [mailtoFallback, setMailtoFallback] = useState<string | null>(null)
  const [shares, setShares] = useState<ShareRecord[]>([])
  const [revokeTarget, setRevokeTarget] = useState<ShareRecord | null>(null)

  useEffect(() => { if (open) setKey(initialKey ?? documents[0]?.key ?? '') }, [open, initialKey])

  useEffect(() => {
    if (!open) return
    setTab('email')
    setHours(settings.documentShareExpiryHours || 72)
  }, [open])

  // The recipient defaults to the customer on the document.
  useEffect(() => {
    if (!open || !doc) return
    setEmail(doc.recipientEmail || '')
    setPhone(doc.recipientPhone || '')
    setLastLink(null)
    setMailtoFallback(null)
  }, [open, doc?.key])

  // Ready-made subject and messages; staff can edit them before sending.
  useEffect(() => {
    if (!open || !doc) return
    const expiresAt = new Date(Date.now() + hours * 3600_000).toISOString()
    const base = { companyName: settings.companyName, customerName: doc.recipientName, type: doc.type, number: doc.number, link: LINK_PLACEHOLDER, expiresAt, timeZone: getBusinessTimeZone(), trackingNumber: doc.trackingNumber }
    setSubject(shareEmailSubject(base))
    setEmailMessage(shareEmailMessage(base))
    setWaMessage(shareWhatsappMessage(base))
  }, [open, doc?.key, hours, settings.companyName])

  async function refreshShares() {
    if (!doc) return
    try { setShares(await listDocumentShares(doc.number)) } catch { setShares([]) }
  }
  useEffect(() => { if (open) void refreshShares() }, [open, doc?.number])

  const emailChoices = useMemo(() => [...new Set(customers.map(customer => customer.email?.trim()).filter((value): value is string => Boolean(value && isValidEmail(value))))].sort(), [customers])
  const phoneDigits = whatsappNumber(phone)

  async function shareByEmail() {
    if (!doc) return
    if (!isValidEmail(email)) { toast.error('Enter a valid email address.'); return }
    if (!subject.trim()) { toast.error('Enter an email subject.'); return }
    setBusy(true)
    setMailtoFallback(null)
    let link: string | null = null
    try {
      const share = await createDocumentShare(doc, 'EMAIL', email.trim(), hours)
      link = share.url
      setLastLink(link)
      const message = emailMessage.includes(LINK_PLACEHOLDER) ? emailMessage.split(LINK_PLACEHOLDER).join(link) : `${emailMessage}\n\n${link}`
      await sendDocumentEmail({ shareId: share.id, link, to: email.trim(), subject: subject.trim(), message })
      toast.success(`${doc.title} emailed to ${email.trim()}.`)
      void refreshShares()
    } catch (error) {
      if (error instanceof EmailNotConfiguredError && link) {
        const body = emailMessage.includes(LINK_PLACEHOLDER) ? emailMessage.split(LINK_PLACEHOLDER).join(link) : `${emailMessage}\n\n${link}`
        setMailtoFallback(`mailto:${encodeURIComponent(email.trim())}?subject=${encodeURIComponent(subject.trim())}&body=${encodeURIComponent(body)}`)
        toast.error('Automatic email is not set up yet. Use “Open in my email app” to send the secure link.', { duration: 7000 })
      } else {
        toast.error(error instanceof Error ? error.message : 'The email could not be sent.')
      }
      void refreshShares()
    } finally {
      setBusy(false)
    }
  }

  async function shareByWhatsapp() {
    if (!doc) return
    if (!phoneDigits) { toast.error('Enter a phone number with its country code, e.g. +255 7xx xxx xxx.'); return }
    // Open the window now (a click), so the browser does not block it after the upload finishes.
    const popup = window.open('', '_blank')
    setBusy(true)
    try {
      const share = await createDocumentShare(doc, 'WHATSAPP', `+${phoneDigits}`, hours)
      setLastLink(share.url)
      const text = waMessage.includes(LINK_PLACEHOLDER) ? waMessage.split(LINK_PLACEHOLDER).join(share.url) : `${waMessage}\n${share.url}`
      const href = `https://wa.me/${phoneDigits}?text=${encodeURIComponent(text)}`
      if (popup) popup.location.href = href
      else window.location.href = href
      toast.success('WhatsApp opened with the message and secure link.')
      void refreshShares()
    } catch (error) {
      popup?.close()
      toast.error(error instanceof Error ? error.message : 'The document could not be shared.')
    } finally {
      setBusy(false)
    }
  }

  async function createLink() {
    if (!doc) return
    setBusy(true)
    try {
      const share = await createDocumentShare(doc, 'LINK', null, hours)
      setLastLink(share.url)
      try { await navigator.clipboard.writeText(share.url); toast.success('Secure link copied.') } catch { toast.success('Secure link created.') }
      void refreshShares()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The link could not be created.')
    } finally {
      setBusy(false)
    }
  }

  async function revoke() {
    if (!revokeTarget) return
    setBusy(true)
    try {
      await revokeDocumentShare(revokeTarget.id)
      toast.success('Link revoked. It no longer opens the document.')
      setRevokeTarget(null)
      void refreshShares()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The link could not be revoked.')
    } finally {
      setBusy(false)
    }
  }

  if (!doc) return null
  const now = Date.now()

  return (
    <>
      <Modal open={open} onClose={() => { if (!busy) onClose() }} title="Share Document" width="max-w-xl">
        <div className="space-y-4">
          {documents.length > 1 ? (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Document</label>
              <select value={doc.key} onChange={event => setKey(event.target.value)} disabled={busy} className="form-input">
                {documents.map(candidate => <option key={candidate.key} value={candidate.key}>{candidate.title}</option>)}
              </select>
            </div>
          ) : <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800">{doc.title}</div>}

          <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1" role="tablist">
            {([['email', 'Email', <MailIcon key="m" />], ['whatsapp', 'WhatsApp', <ChatIcon key="w" />], ['link', 'Copy link', <LinkIcon key="l" />]] as const).map(([value, label, icon]) => (
              <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)}
                className={`flex min-h-10 items-center justify-center gap-1.5 rounded-lg text-xs font-semibold ${tab === value ? 'bg-white text-navy-800 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                {icon} {label}
              </button>
            ))}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Link works for</label>
            <select value={hours} onChange={event => setHours(Number(event.target.value))} disabled={busy} className="form-input">
              {[...new Set([settings.documentShareExpiryHours || 72, ...SHARE_EXPIRY_CHOICES.map(choice => choice.hours)])].sort((a, b) => a - b).map(value => (
                <option key={value} value={value}>{SHARE_EXPIRY_CHOICES.find(choice => choice.hours === value)?.label ?? `${value} hours`}{value === (settings.documentShareExpiryHours || 72) ? ' (default)' : ''}</option>
              ))}
            </select>
          </div>

          {tab === 'email' && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">To <span className="text-red-500">*</span></label>
                <input type="email" list="share-email-choices" value={email} onChange={event => setEmail(event.target.value)} placeholder="customer@example.com" disabled={busy} className="form-input" />
                <datalist id="share-email-choices">{emailChoices.map(value => <option key={value} value={value} />)}</datalist>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Subject</label>
                <input value={subject} onChange={event => setSubject(event.target.value)} disabled={busy} className="form-input" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Message</label>
                <textarea value={emailMessage} onChange={event => setEmailMessage(event.target.value)} rows={8} disabled={busy} className="form-input resize-y text-sm" />
                <p className="mt-1 text-[11px] text-slate-500">The PDF is attached and {LINK_PLACEHOLDER} is replaced with the secure download link.</p>
              </div>
              <button type="button" onClick={() => void shareByEmail()} disabled={busy} className="primary-button min-h-11 w-full justify-center gap-2 disabled:opacity-50">
                <MailIcon /> {busy ? 'Sending…' : 'Send Email'}
              </button>
              {mailtoFallback && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  Automatic email sending is not set up on the server yet, so the PDF could not be attached. The secure link was created — send it from your own email app:
                  <a href={mailtoFallback} className="secondary-button mt-2 min-h-10 w-full justify-center">Open in my email app</a>
                </div>
              )}
            </div>
          )}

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
                <p className="mt-1 text-[11px] text-slate-500">{LINK_PLACEHOLDER} is replaced with the secure download link. Nothing is sent until you press Send in WhatsApp.</p>
              </div>
              <button type="button" onClick={() => void shareByWhatsapp()} disabled={busy} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                <ChatIcon /> {busy ? 'Preparing…' : 'Open WhatsApp'}
              </button>
            </div>
          )}

          {tab === 'link' && (
            <div className="space-y-3">
              <p className="text-sm text-slate-600">Creates a secure link to this PDF that you can paste anywhere. It stops working when it expires or when you revoke it.</p>
              <button type="button" onClick={() => void createLink()} disabled={busy} className="primary-button min-h-11 w-full justify-center gap-2 disabled:opacity-50"><LinkIcon /> {busy ? 'Creating…' : 'Create & copy link'}</button>
            </div>
          )}

          {lastLink && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <div className="text-xs font-semibold text-emerald-800">Secure link</div>
              <div className="mt-1 flex gap-2">
                <input readOnly value={lastLink} className="form-input min-w-0 flex-1 bg-white font-mono text-xs" onFocus={event => event.target.select()} aria-label="Secure link" data-testid="share-link" />
                <button type="button" onClick={() => { void navigator.clipboard.writeText(lastLink).then(() => toast.success('Link copied.'), () => toast.error('Copy failed. Select the link and copy it.')) }} className="secondary-button min-h-10">Copy</button>
              </div>
            </div>
          )}

          {shares.length > 0 && (
            <div className="border-t border-slate-100 pt-3">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Shared links for {doc.number}</div>
              <ul className="space-y-1.5">
                {shares.map(share => {
                  const expired = new Date(share.expiresAt).getTime() <= now
                  const state = share.revokedAt ? 'Revoked' : expired ? 'Expired' : 'Active'
                  return (
                    <li key={share.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-100 px-2.5 py-2 text-xs">
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${state === 'Active' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{state}</span>
                      <span className="font-semibold text-slate-700">{share.channel === 'EMAIL' ? 'Email' : share.channel === 'WHATSAPP' ? 'WhatsApp' : 'Link'}</span>
                      {share.recipient && <span className="truncate text-slate-500">{share.recipient}</span>}
                      {share.emailStatus === 'FAILED' && <span className="text-red-600">email failed</span>}
                      <span className="text-slate-400">· by {share.createdByName} · opened {share.accessCount}×</span>
                      {state === 'Active' && <button type="button" onClick={() => setRevokeTarget(share)} className="ml-auto min-h-8 rounded px-2 font-semibold text-red-600 hover:bg-red-50">Revoke</button>}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      </Modal>
      <ConfirmDialog open={!!revokeTarget} title="Revoke this link?" message="Anyone with this link will no longer be able to open the document. You can share it again with a new link." confirmLabel="Revoke" busy={busy}
        onConfirm={() => void revoke()} onCancel={() => setRevokeTarget(null)} />
    </>
  )
}

export const ShareIcon = ({ className = 'size-3.5' }: { className?: string }) => <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" /></svg>
const MailIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
const ChatIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
const LinkIcon = () => <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" /></svg>
