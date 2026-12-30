import { useEffect, useState } from 'react'
import BrandLogo from '../components/BrandLogo'
import PDFViewer from '../components/PDFViewer'
import { useAppStore } from '../store/useAppStore'
import { isShareToken, SHARE_DOCUMENT_LABELS } from '../lib/documentShareText'
import type { ShareDocumentType } from '../lib/documentShareText'

interface Loaded { url: string; fileName: string; number: string; type: ShareDocumentType | ''; expiresAt: string; companyName: string }

/**
 * Public page for a shared document link (<app>/?document=<token>). The
 * shared-document Edge Function checks the token and returns only that document;
 * no sign-in, Storage path or Storage URL is involved.
 */
export default function SharedDocument({ token }: { token: string }) {
  const settings = useAppStore(state => state.settings)
  const [doc, setDoc] = useState<Loaded | null>(null)
  const [error, setError] = useState('')
  const [viewing, setViewing] = useState(false)

  useEffect(() => {
    let objectUrl: string | null = null
    let cancelled = false
    async function load() {
      if (!isShareToken(token)) { setError('This document link is not valid.'); return }
      const base = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, '')
      const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined
      if (!base || !key) { setError('Documents are temporarily unavailable.'); return }
      try {
        const response = await fetch(`${base}/functions/v1/shared-document`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: key },
          body: JSON.stringify({ token }),
        })
        if (!response.ok) {
          const payload = await response.json().catch(() => null) as { error?: string } | null
          if (!cancelled) setError(payload?.error || 'This document could not be opened.')
          return
        }
        if (response.headers.get('Content-Type')?.includes('application/json')) {
          // Shared by ChatGPT or Claude: the facts come instead of a file, and the PDF is drawn here.
          const share = await response.json()
          const { sharedDocumentPdf } = await import('../lib/sharedDocumentPdf')
          objectUrl = await sharedDocumentPdf(share.payload)
          if (!cancelled) setDoc({ url: objectUrl, fileName: share.fileName, number: share.number, type: share.type, expiresAt: share.expiresAt, companyName: share.companyName })
          return
        }
        const blob = await response.blob()
        const disposition = response.headers.get('Content-Disposition') ?? ''
        const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'document.pdf'
        objectUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
        if (cancelled) return
        setDoc({
          url: objectUrl,
          fileName,
          number: decodeURIComponent(response.headers.get('X-Document-Number') ?? ''),
          type: (response.headers.get('X-Document-Type') ?? '') as ShareDocumentType | '',
          expiresAt: response.headers.get('X-Document-Expires') ?? '',
          companyName: decodeURIComponent(response.headers.get('X-Company-Name') ?? ''),
        })
      } catch {
        if (!cancelled) setError('This document could not be opened. Check your connection and try again.')
      }
    }
    void load()
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [token])

  const companyName = doc?.companyName || settings.companyName
  const label = doc?.type ? SHARE_DOCUMENT_LABELS[doc.type] : 'Document'
  const expires = doc?.expiresAt ? new Date(doc.expiresAt) : null

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="border-b border-white/10 bg-navy-950">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-4">
          <div className="flex h-10 items-center rounded-lg bg-white px-2"><BrandLogo className="h-8" priority /></div>
          <div className="text-sm font-bold tracking-wide text-white">{companyName}</div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-10">
        <section className="premium-card p-6 text-center sm:p-8">
          {!doc && !error && <p className="text-sm text-slate-500" role="status">Opening your document…</p>}
          {error && (
            <div role="alert">
              <h1 className="text-lg font-bold text-slate-900">Document unavailable</h1>
              <p className="mt-2 text-sm text-slate-600">{error}</p>
            </div>
          )}
          {doc && (
            <div>
              <div className="text-xs font-bold uppercase tracking-[0.16em] text-navy-600">{label}</div>
              <h1 className="mt-1 font-mono text-xl font-bold text-slate-900" data-testid="shared-document-number">{doc.number}</h1>
              {expires && !Number.isNaN(expires.getTime()) && <p className="mt-2 text-xs text-slate-500">This secure link works until {expires.toLocaleString()}.</p>}
              <div className="mx-auto mt-6 grid max-w-sm gap-2 sm:grid-cols-2">
                <button type="button" onClick={() => setViewing(true)} className="secondary-button min-h-11 justify-center">View</button>
                <a href={doc.url} download={doc.fileName} className="primary-button min-h-11 justify-center">Download PDF</a>
              </div>
            </div>
          )}
        </section>
        <p className="mt-6 text-center text-xs text-slate-500">Shared securely by {companyName}. If you were not expecting this document, you can ignore it.</p>
      </main>
      {doc && viewing && <PDFViewer url={doc.url} title={`${label} ${doc.number}`} onClose={() => setViewing(false)} />}
    </div>
  )
}
