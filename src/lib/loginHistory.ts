// Pairs login and logout events into sessions for the Login History panel.

export interface LoginEventRow {
  staff_id: string
  staff_name: string
  event: 'LOGIN' | 'LOGOUT'
  occurred_at: string
  user_agent?: string | null
}

export interface LoginSession {
  staffId: string
  staffName: string
  loginAt?: string
  logoutAt?: string
  device?: string
}

export function deviceLabel(userAgent?: string | null): string | undefined {
  if (!userAgent) return undefined
  if (/KitomangaApp\/windows/i.test(userAgent)) return 'Windows app'
  if (/KitomangaApp\/android/i.test(userAgent)) return 'Android app'
  if (/KitomangaApp\/ios/i.test(userAgent)) return 'iPhone app'
  const os = /Android/i.test(userAgent) ? 'Android' : /iPhone|iPad/i.test(userAgent) ? 'iPhone' : /Windows/i.test(userAgent) ? 'Windows' : /Mac OS/i.test(userAgent) ? 'Mac' : /Linux/i.test(userAgent) ? 'Linux' : 'Other'
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /Chrome\//.test(userAgent) ? 'Chrome' : /Firefox\//.test(userAgent) ? 'Firefox' : /Safari\//.test(userAgent) ? 'Safari' : 'Browser'
  return `${browser} on ${os}`
}

// Events may arrive in any order; the result is newest first. A logout is
// matched to the same staff member's latest earlier login that has no logout.
export function buildLoginSessions(events: readonly LoginEventRow[]): LoginSession[] {
  const ordered = [...events].sort((a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime())
  const sessions: LoginSession[] = []
  const open = new Map<string, LoginSession>()
  for (const event of ordered) {
    if (event.event === 'LOGIN') {
      const session: LoginSession = { staffId: event.staff_id, staffName: event.staff_name, loginAt: event.occurred_at, device: deviceLabel(event.user_agent) }
      sessions.push(session)
      open.set(event.staff_id, session)
    } else {
      const session = open.get(event.staff_id)
      if (session) {
        session.logoutAt = event.occurred_at
        open.delete(event.staff_id)
      } else {
        sessions.push({ staffId: event.staff_id, staffName: event.staff_name, logoutAt: event.occurred_at, device: deviceLabel(event.user_agent) })
      }
    }
  }
  return sessions.reverse()
}

export function sessionDuration(session: LoginSession): string | undefined {
  if (!session.loginAt || !session.logoutAt) return undefined
  const minutes = Math.max(0, Math.round((new Date(session.logoutAt).getTime() - new Date(session.loginAt).getTime()) / 60000))
  const hours = Math.floor(minutes / 60)
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}
