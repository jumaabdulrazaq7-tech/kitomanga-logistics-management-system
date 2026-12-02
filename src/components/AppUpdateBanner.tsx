import { useEffect, useState } from 'react'
import { parseNativeShell, pendingNativeUpdate, type NativeRelease, type NativeReleaseManifest } from '../lib/appUpdate'

const CHECK_INTERVAL_MS = 10 * 60 * 1000

async function fetchJson<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' })
    if (!response.ok) return null
    return (await response.json()) as T
  } catch {
    return null
  }
}

const PLATFORM_LABEL = { android: 'Android', windows: 'Windows', ios: 'iPhone' } as const

/**
 * Bottom banner that tells staff when an update is ready:
 * - "new version of the system" when the website was redeployed while the
 *   page was open (one tap reloads), and
 * - "new version of the app" when a newer Windows installer / Android APK is
 *   published under /downloads (one tap downloads it; installing it over the
 *   old app keeps the user's sign-in and settings).
 */
export default function AppUpdateBanner() {
  const [webUpdateReady, setWebUpdateReady] = useState(false)
  const [nativeRelease, setNativeRelease] = useState<NativeRelease | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const shell = typeof navigator === 'undefined' ? null : parseNativeShell(navigator.userAgent)

  useEffect(() => {
    if (!import.meta.env.PROD) return
    let cancelled = false

    async function check() {
      const current = await fetchJson<{ build?: string }>('/version.json')
      if (!cancelled && current?.build && current.build !== __APP_BUILD_ID__) setWebUpdateReady(true)
      if (shell) {
        const manifest = await fetchJson<NativeReleaseManifest>('/downloads/latest.json')
        if (!cancelled) setNativeRelease(pendingNativeUpdate(shell, manifest))
      }
    }

    function onVisible() {
      if (document.visibilityState === 'visible') check()
    }

    check()
    const timer = window.setInterval(check, CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  if (dismissed || (!webUpdateReady && !nativeRelease)) return null

  return (
    <div role="status" className="fixed inset-x-3 bottom-3 z-[60] mx-auto flex max-w-xl flex-wrap items-center gap-3 rounded-xl bg-navy-900 px-4 py-3 text-sm text-white shadow-2xl sm:flex-nowrap">
      <div className="min-w-0 flex-1">
        {nativeRelease && shell ? (
          <>
            <div className="font-semibold">New {PLATFORM_LABEL[shell.platform]} app version {nativeRelease.version}</div>
            <div className="text-navy-200 text-xs">Download it and install it over the current app. Your data stays the same.</div>
          </>
        ) : (
          <>
            <div className="font-semibold">A new version of the system is available</div>
            <div className="text-navy-200 text-xs">Refresh to load the latest changes.</div>
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button onClick={() => setDismissed(true)} className="min-h-10 rounded-lg px-3 text-navy-200 hover:bg-white/10 hover:text-white">Later</button>
        {nativeRelease && shell ? (
          <a href={nativeRelease.url} download className="flex min-h-10 items-center rounded-lg bg-cargo-500 px-4 font-semibold text-white hover:bg-cargo-600">Download update</a>
        ) : (
          <button onClick={() => window.location.reload()} className="min-h-10 rounded-lg bg-cargo-500 px-4 font-semibold text-white hover:bg-cargo-600">Refresh</button>
        )}
      </div>
    </div>
  )
}
