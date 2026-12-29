import test from 'node:test'
import assert from 'node:assert/strict'
import { assistantForCallback } from './assistantAccess.ts'

test('only ChatGPT and Claude themselves may receive the sign-in code', () => {
  assert.equal(assistantForCallback('https://claude.ai/api/mcp/auth_callback?code=1'), 'Claude')
  assert.equal(assistantForCallback('https://claude.com/api/mcp/auth_callback'), 'Claude')
  assert.equal(assistantForCallback('https://chatgpt.com/connector/oauth/aB3_x-9?code=1&state=2'), 'ChatGPT')
  assert.equal(assistantForCallback('https://chatgpt.com/connector_platform_oauth_redirect'), 'ChatGPT')
  for (const url of [
    'http://claude.ai/x', 'https://claude.ai.evil.test/x', 'https://evil.test/claude.ai', 'https://claude.ai@evil.test/', 'https://claude.ai:8443/x',
    'http://chatgpt.com/connector/oauth/a', 'https://chatgpt.com.evil.test/connector/oauth/a', 'https://evil.chatgpt.com/connector/oauth/a',
    'https://chatgpt.com/g/some-page', 'https://chatgpt.com/connector/oauth/a/../../../share/x', 'https://chatgpt.com/connector/oauth/',
    'http://localhost:3118/callback', 'javascript:alert(1)', '',
  ]) assert.equal(assistantForCallback(url), null, url)
})
