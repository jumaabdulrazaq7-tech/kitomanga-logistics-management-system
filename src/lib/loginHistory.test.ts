import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLoginSessions, deviceLabel, sessionDuration } from './loginHistory.ts'

test('login and logout pair into sessions per staff member, newest first', () => {
  const sessions = buildLoginSessions([
    { staff_id: 'a', staff_name: 'Asha', event: 'LOGOUT', occurred_at: '2026-12-14T12:30:00Z' },
    { staff_id: 'a', staff_name: 'Asha', event: 'LOGIN', occurred_at: '2026-12-14T08:00:00Z' },
    { staff_id: 'b', staff_name: 'Juma', event: 'LOGIN', occurred_at: '2026-12-14T09:00:00Z' },
  ])
  assert.deepEqual(sessions.map(s => [s.staffName, Boolean(s.loginAt), Boolean(s.logoutAt)]), [['Juma', true, false], ['Asha', true, true]])
  assert.equal(sessionDuration(sessions[1]), '4h 30m')
  assert.equal(sessionDuration(sessions[0]), undefined)
})

test('a new login without a logout leaves the earlier session open', () => {
  const sessions = buildLoginSessions([
    { staff_id: 'a', staff_name: 'Asha', event: 'LOGIN', occurred_at: '2026-12-13T08:00:00Z' },
    { staff_id: 'a', staff_name: 'Asha', event: 'LOGIN', occurred_at: '2026-12-14T08:00:00Z' },
    { staff_id: 'a', staff_name: 'Asha', event: 'LOGOUT', occurred_at: '2026-12-14T09:00:00Z' },
  ])
  assert.equal(sessions[0].logoutAt, '2026-12-14T09:00:00Z')
  assert.equal(sessions[1].logoutAt, undefined)
})

test('device names are readable', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537 KitomangaApp/windows/1.0.1'), 'Windows app')
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537'), 'Chrome on Android')
})
