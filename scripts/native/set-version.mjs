#!/usr/bin/env node
// Sets the version of the installed apps (Windows, Android, iPhone shells).
//
//   node scripts/native/set-version.mjs 1.1.0
//
// Writes native/version.json (bumping the Android build number) and the
// Windows shell's tauri.conf.json / Cargo.toml. capacitor.config.ts and
// android/app/build.gradle read native/version.json directly.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const version = process.argv[2]
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Usage: node scripts/native/set-version.mjs <major.minor.patch>')
  process.exit(1)
}

const versionFile = path.join(root, 'native/version.json')
const current = JSON.parse(readFileSync(versionFile, 'utf8'))
const next = { version, build: current.version === version ? current.build : current.build + 1 }
writeFileSync(versionFile, JSON.stringify(next, null, 2) + '\n')

const tauriFile = path.join(root, 'desktop/src-tauri/tauri.conf.json')
const tauri = JSON.parse(readFileSync(tauriFile, 'utf8'))
tauri.version = version
for (const window of tauri.app.windows) {
  window.userAgent = window.userAgent.replace(/KitomangaApp\/windows\/[\d.]+/, `KitomangaApp/windows/${version}`)
}
writeFileSync(tauriFile, JSON.stringify(tauri, null, 2) + '\n')

const cargoFile = path.join(root, 'desktop/src-tauri/Cargo.toml')
writeFileSync(cargoFile, readFileSync(cargoFile, 'utf8').replace(/^version = "[^"]*"/m, `version = "${version}"`))

console.log(`Native apps set to version ${next.version} (Android build ${next.build}).`)
