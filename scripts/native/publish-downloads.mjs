#!/usr/bin/env node
// Copies freshly built installers into public/downloads/ and updates
// public/downloads/latest.json, which the installed apps read to offer
// updates. Used by .github/workflows/native-apps.yml.
//
//   node scripts/native/publish-downloads.mjs --android path/to/app.apk --windows path/to/setup.exe
import { copyFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { version } = JSON.parse(readFileSync(path.join(root, 'native/version.json'), 'utf8'))
const downloads = path.join(root, 'public/downloads')
mkdirSync(downloads, { recursive: true })

const FILE_NAMES = {
  android: 'KITOMANGA-LOGISTICS-Android.apk',
  windows: 'KITOMANGA-LOGISTICS-Windows-Setup.exe',
}

const args = process.argv.slice(2)
const manifestFile = path.join(downloads, 'latest.json')
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))

for (let i = 0; i < args.length; i += 2) {
  const platform = args[i].replace(/^--/, '')
  const source = args[i + 1]
  if (!(platform in FILE_NAMES) || !source) {
    console.error(`Unknown argument ${args[i]}`)
    process.exit(1)
  }
  copyFileSync(source, path.join(downloads, FILE_NAMES[platform]))
  manifest[platform] = { version, url: `/downloads/${FILE_NAMES[platform]}` }
  console.log(`${platform}: ${FILE_NAMES[platform]} -> version ${version}`)
}

writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n')
