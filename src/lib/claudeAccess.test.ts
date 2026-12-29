import test from 'node:test'
import assert from 'node:assert/strict'
import { isClaudeCallback } from './claudeAccess.ts'

test('only Claude itself may receive the sign-in code', () => {
  assert.ok(isClaudeCallback('https://claude.ai/api/mcp/auth_callback?code=1'))
  assert.ok(isClaudeCallback('https://claude.com/api/mcp/auth_callback'))
  for (const url of ['http://claude.ai/x', 'https://claude.ai.evil.test/x', 'https://evil.test/claude.ai', 'https://claude.ai@evil.test/', 'https://claude.ai:8443/x', 'http://localhost:3118/callback', 'javascript:alert(1)', '']) {
    assert.equal(isClaudeCallback(url), false, url)
  }
})
