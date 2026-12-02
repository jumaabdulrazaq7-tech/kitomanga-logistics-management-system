/**
 * Update checks for the web app and the installed native shells.
 *
 * Installed apps (Windows, Android, iPhone) load the live web app, so a new
 * website deploy reaches them as soon as the page reloads. Two things can
 * still be out of date:
 *   1. a page left open across a deploy (still running the old bundle), and
 *   2. the native shell itself, which only changes when a new installer/APK
 *      is published to /downloads.
 * The shells add `KitomangaApp/<platform>/<version>` to their user agent so
 * the web app can tell which shell it runs in.
 */

export type NativePlatform = 'android' | 'windows' | 'ios'

export interface NativeShell {
  platform: NativePlatform
  version: string
}

export interface NativeRelease {
  version: string
  url: string
}

export type NativeReleaseManifest = Partial<Record<NativePlatform, NativeRelease>>

const SHELL_PATTERN = /KitomangaApp\/(android|windows|ios)\/(\d+(?:\.\d+){0,2})/

export function parseNativeShell(userAgent: string): NativeShell | null {
  const match = SHELL_PATTERN.exec(userAgent)
  if (!match) return null
  return { platform: match[1] as NativePlatform, version: match[2] }
}

function versionParts(version: string): number[] {
  const parts = version.trim().split('.').map(part => Number.parseInt(part, 10))
  while (parts.length < 3) parts.push(0)
  return parts.map(part => (Number.isFinite(part) ? part : 0))
}

/** True when `candidate` is a strictly newer x.y.z version than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = versionParts(candidate)
  const b = versionParts(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return false
}

/** The release the current shell should update to, or null if it is current. */
export function pendingNativeUpdate(shell: NativeShell | null, manifest: NativeReleaseManifest | null): NativeRelease | null {
  if (!shell || !manifest) return null
  const release = manifest[shell.platform]
  if (!release?.version || !release.url) return null
  return isNewerVersion(release.version, shell.version) ? release : null
}
