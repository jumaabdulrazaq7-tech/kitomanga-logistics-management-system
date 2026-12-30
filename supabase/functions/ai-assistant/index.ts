// Remote MCP server: lets a staff member work in the app by telling ChatGPT or Claude
// what to do. The assistant signs in through Supabase Auth's OAuth 2.1 server and
// every call here runs with that person's own access token, so the database
// applies the same role checks as in the app. The service key is used only to
// sign confirmation codes, never to read or write data.
import { bearerToken, envKey, publicClient, userClient } from '../_shared/supabase.ts'
import { handleMcpMessage, type AssistantDb } from '../_shared/assistant-tools.ts'

const MAX_BODY = 200_000
// Set the APP_URL secret if the app moves to another address.
const APP_URL = 'https://app.kitomangalogistics.com'

function reply(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  })
}

export async function handleRequest(request: Request): Promise<Response> {
  const base = Deno.env.get('SUPABASE_URL')!.replace(/\/+$/, '')
  const resource = `${base}/functions/v1/ai-assistant`
  const metadataUrl = `${resource}/.well-known/oauth-protected-resource`

  if (new URL(request.url).pathname.endsWith('/.well-known/oauth-protected-resource')) {
    if (request.method !== 'GET') return reply({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
    return reply({
      resource,
      authorization_servers: [`${base}/auth/v1`],
      scopes_supported: ['email'],
      bearer_methods_supported: ['header'],
      resource_name: 'Kitomanga Logistics',
    })
  }

  const signIn = () => reply({ error: 'unauthorized' }, 401, {
    'WWW-Authenticate': `Bearer resource_metadata="${metadataUrl}", scope="email"`,
  })
  const token = bearerToken(request)
  if (!token) return signIn()
  // Asks Supabase Auth, so a disconnected or signed-out session stops at once.
  const { data, error } = await publicClient().auth.getUser(token)
  if (error || !data.user) return signIn()

  if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405, { Allow: 'POST' })
  const text = await request.text()
  if (text.length > MAX_BODY) return reply({ error: 'payload_too_large' }, 413)
  let message: unknown
  try { message = JSON.parse(text) } catch {
    return reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
  }

  const answer = await handleMcpMessage(message, {
    db: userClient(token) as unknown as AssistantDb,
    userId: data.user.id,
    secret: envKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'),
    appUrl: (Deno.env.get('APP_URL') || APP_URL).replace(/\/+$/, ''),
  })
  return answer === null ? reply(null, 202) : reply(answer)
}

if (import.meta.main) Deno.serve(handleRequest)
