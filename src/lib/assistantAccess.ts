export type Assistant = 'ChatGPT' | 'Claude'

/**
 * Which assistant finishes signing in at this address, or null when it is
 * neither ChatGPT nor Claude. Only these may receive the sign-in code.
 */
export function assistantForCallback(url: string): Assistant | null {
  try {
    const { protocol, hostname, pathname, port, username, password } = new URL(url)
    if (protocol !== 'https:' || port || username || password) return null
    if (hostname === 'claude.ai' || hostname === 'claude.com') return 'Claude'
    // https://developers.openai.com/plugins/build/auth (redirect URLs)
    if (hostname === 'chatgpt.com' && /^\/(connector_platform_oauth_redirect|connector\/oauth\/[\w-]+)$/.test(pathname)) return 'ChatGPT'
    return null
  } catch {
    return null
  }
}
