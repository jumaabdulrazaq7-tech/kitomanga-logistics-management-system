/** True only for the address where Claude itself finishes signing in. */
export function isClaudeCallback(url: string): boolean {
  try {
    const { protocol, hostname, port, username, password } = new URL(url)
    return protocol === 'https:' && !port && !username && !password && (hostname === 'claude.ai' || hostname === 'claude.com')
  } catch {
    return false
  }
}
