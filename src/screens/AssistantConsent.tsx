import { useEffect, useState } from 'react'
import BrandLogo from '../components/BrandLogo'
import { assistantForCallback } from '../lib/assistantAccess'
import { supabase } from '../lib/supabase'
import { useAuthStore } from '../store/useAuthStore'

const EXPIRED = 'This request is not valid or has expired. Go back to ChatGPT or Claude and connect again.'
const REFUSED = 'This request did not come from ChatGPT or Claude, so it was refused.'

// Where ChatGPT or Claude sends a staff member to allow it to work in the app as them.
export default function AssistantConsent() {
  const user = useAuthStore(state => state.currentUser)
  const logout = useAuthStore(state => state.logout)
  const [authorizationId] = useState(() => new URLSearchParams(window.location.search).get('authorization_id') ?? '')
  const [callback, setCallback] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const assistant = assistantForCallback(callback)
  const allowed = user?.role === 'Admin' || user?.role === 'Manager'

  function leaveTo(url: string) {
    // Only the assistant's own address may receive the sign-in code.
    if (!assistantForCallback(url)) { setError(REFUSED); return }
    window.location.assign(url)
  }

  useEffect(() => {
    if (!allowed) return
    if (!authorizationId) { setError(EXPIRED); return }
    supabase.auth.oauth.getAuthorizationDetails(authorizationId).then(({ data, error: failure }) => {
      if (failure || !data) setError(EXPIRED)
      else if ('redirect_url' in data) leaveTo(data.redirect_url)
      else if (!assistantForCallback(data.redirect_uri)) setError(REFUSED)
      else setCallback(data.redirect_uri)
    }).catch(() => setError(EXPIRED))
  }, [authorizationId, allowed])

  async function decide(approve: boolean) {
    setBusy(true)
    const options = { skipBrowserRedirect: true }
    const { data, error: failure } = await (approve
      ? supabase.auth.oauth.approveAuthorization(authorizationId, options)
      : supabase.auth.oauth.denyAuthorization(authorizationId, options))
    setBusy(false)
    if (failure || !data) { setCallback(''); setError(EXPIRED) }
    else leaveTo(data.redirect_url)
  }

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-slate-100 px-4 py-8 safe-area-page sm:px-6">
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl sm:p-8">
        <BrandLogo className="mb-6 h-12 w-auto" priority />
        <h1 className="text-xl font-bold text-slate-900">{assistant ? `Let ${assistant} work in this app?` : 'Connect an AI assistant'}</h1>
        <p className="mt-2 text-sm text-slate-600">Signed in as <strong translate="no">{user?.name}</strong> · <span>{user?.role}</span></p>

        {!allowed ? (
          <div role="alert" className="mt-5 rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-700">Only Admins and Managers can connect an AI assistant.</div>
        ) : error ? (
          <div role="alert" className="mt-5 rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-700">{error}</div>
        ) : !callback ? (
          <p className="mt-5 text-sm text-slate-500">Checking the request…</p>
        ) : (
          <>
            <ul className="mt-5 list-disc space-y-2 rounded-xl bg-slate-50 p-4 pl-8 text-sm text-slate-700">
              <li>{`${assistant} will be able to see and save what you can: customers, shipments, invoices, payments, expenses and account entries.`}</li>
              <li>It is told to show you each entry and wait for your yes before saving it. Everything it saves is recorded under your name.</li>
              <li>You can disconnect it at any time under Work with AI.</li>
            </ul>
            <p className="mt-3 text-xs text-slate-500">You will be sent back to <span translate="no" className="font-mono">{new URL(callback).hostname}</span></p>
            <div className="mt-6 space-y-3">
              <button type="button" disabled={busy} onClick={() => void decide(true)} className="primary-button min-h-11 w-full">Allow</button>
              <button type="button" disabled={busy} onClick={() => void decide(false)} className="secondary-button min-h-11 w-full">Do not allow</button>
            </div>
          </>
        )}
        {(error || !allowed) && <a href="/" className="secondary-button mt-5 flex min-h-11 w-full items-center justify-center">Open the app</a>}
        <button type="button" onClick={() => void logout()} className="mt-4 w-full text-center text-xs text-slate-500 hover:underline">Use another account</button>
      </section>
    </main>
  )
}
