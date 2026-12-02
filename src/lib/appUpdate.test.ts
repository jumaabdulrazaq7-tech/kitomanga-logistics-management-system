import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isNewerVersion, parseNativeShell, pendingNativeUpdate } from './appUpdate.ts'

test('parseNativeShell reads the shell marker from the user agent', () => {
  assert.deepEqual(parseNativeShell('Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile KitomangaApp/android/1.2.0'), { platform: 'android', version: '1.2.0' })
  assert.deepEqual(parseNativeShell('Mozilla/5.0 Edg/131.0 KitomangaApp/windows/2.0.1'), { platform: 'windows', version: '2.0.1' })
  assert.equal(parseNativeShell('Mozilla/5.0 (iPhone) Safari/604.1'), null)
})

test('isNewerVersion compares x.y.z numerically', () => {
  assert.equal(isNewerVersion('1.0.1', '1.0.0'), true)
  assert.equal(isNewerVersion('1.10.0', '1.9.9'), true)
  assert.equal(isNewerVersion('1.0', '1.0.0'), false)
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false)
  assert.equal(isNewerVersion('0.9.9', '1.0.0'), false)
})

test('pendingNativeUpdate only offers a newer release for the same platform', () => {
  const manifest = {
    android: { version: '1.1.0', url: '/downloads/KITOMANGA-LOGISTICS-Android.apk' },
    windows: { version: '1.0.0', url: '/downloads/KITOMANGA-LOGISTICS-Windows-Setup.exe' },
  }
  assert.deepEqual(pendingNativeUpdate({ platform: 'android', version: '1.0.0' }, manifest), manifest.android)
  assert.equal(pendingNativeUpdate({ platform: 'windows', version: '1.0.0' }, manifest), null)
  assert.equal(pendingNativeUpdate({ platform: 'ios', version: '1.0.0' }, manifest), null)
  assert.equal(pendingNativeUpdate(null, manifest), null)
})
