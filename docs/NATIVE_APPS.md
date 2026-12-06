# Installable apps (Windows, Android, iPhone)

The installable apps are thin shells around the live web app at
https://app.kitomangalogistics.com. They do not bundle a copy of the system,
so **every website deploy reaches every installed app automatically** the
next time it opens (or when staff tap *Refresh* on the update banner).

| Platform | Technology | Where it lives | Install file |
| --- | --- | --- | --- |
| Windows 10/11 | Tauri 2 (WebView2) | `desktop/src-tauri/` | `KITOMANGA-LOGISTICS-Windows-Setup.exe` |
| Android 7+ | Capacitor 8 | `android/` | `KITOMANGA-LOGISTICS-Android.apk` |
| iPhone / iPad | Capacitor 8 | `ios/` | needs an Apple Developer account (see below) |

Staff download page: **https://app.kitomangalogistics.com/downloads/**

> **Status (2026-12-03):** only the Windows app is published. Android and
> iPhone show "Coming soon" on the download page; their projects stay in
> `android/` and `ios/`, and the release workflow builds Windows only.

## How updates work

1. **System changes** (screens, reports, fixes): merge to `main` as usual.
   Vercel deploys, and installed apps load the new version. A page left open
   notices the new deploy within 10 minutes (it compares `/version.json` with
   its own build id) and shows *"A new version of the system is available"*.
2. **App shell changes** (icon, name, start screen, native code): run the
   *Build installable apps* GitHub Action with a new version number. It builds
   the Windows installer and opens a pull request that adds
   them to `public/downloads/` and updates `public/downloads/latest.json`.
   After it is merged, installed apps with an older version show
   *"New Android/Windows app version"* with a *Download update* button.
   Installing over the old app keeps the user signed in.

## Direct label printing (Windows 1.0.2+)

The Windows shell exposes two commands to the live web app only
(`desktop/src-tauri/capabilities/label-printing.json`): `list_printers` and
`print_raw`, which sends bytes to a printer as a RAW job. The web app draws
item stickers and shipping labels at 8 dots/mm (`src/lib/labelRaster.ts`),
turns them into ESC/POS raster commands (`src/lib/escpos.ts`) and feeds the
label gap after each one, so labels print at the label-roll size from
Settings -> Printing without the print dialog. Each PC picks its label
printer under Settings -> Printing -> Direct Label Printing (stored on that
PC). Browsers and older app versions keep using the print dialog.

Each shell adds `KitomangaApp/<platform>/<version>` to its user agent; see
`src/lib/appUpdate.ts` and `src/components/AppUpdateBanner.tsx`.

## One-time setup (Android, when it is re-enabled)

Add two repository secrets (GitHub -> Settings -> Secrets and variables ->
Actions):

- `ANDROID_KEYSTORE_BASE64`: the release keystore, base64 encoded
- `ANDROID_KEYSTORE_PASSWORD`: its password (key alias `kitomanga`)

Keep a safe copy of the keystore. If it is lost, phones cannot update the
app; everybody would have to uninstall and install a new one.

## Releasing a new app version

1. GitHub -> Actions -> *Build installable apps* -> *Run workflow*.
2. Enter the new version, for example `1.0.2` (must be higher than the
   current one in `native/version.json`).
3. Merge the pull request it opens (branch `apps/v1.0.2`). If the repository
   does not allow Actions to open pull requests, open one from that branch.

Locally, `node scripts/native/set-version.mjs 1.0.1` updates the version
files, and `node scripts/native/publish-downloads.mjs --android <apk>
--windows <exe>` copies built files into `public/downloads/`.

## Windows notes

- On start the window shows a branded screen (`native/desktop/index.html`)
  that checks the connection, then opens the live system. Offline, it shows a
  "No internet connection" card with *Try again*. The title bar is painted
  brand navy (Windows 11) or dark (Windows 10) in `desktop/src-tauri/src/main.rs`.
- The installer installs per user (no administrator rights needed) and
  installs Microsoft Edge WebView2 if the PC does not have it.
- It is not code signed, so Windows SmartScreen shows *"Windows protected your
  PC"* the first time: *More info* -> *Run anyway*. A code-signing
  certificate (or Azure Trusted Signing) removes this warning.
- Build on Windows: `cd desktop/src-tauri && pnpm exec tauri build`.

## Android notes

- The APK is installed directly (sideloaded). Phones ask once to allow
  installing from the browser.
- Camera permission is declared for QR scanning (Scan Item).
- Build locally: `pnpm exec cap sync android`, then
  `cd android && ./gradlew assembleRelease` with `KML_ANDROID_KEYSTORE_PATH`
  and `KML_ANDROID_KEYSTORE_PASSWORD` set.
- Publishing on Google Play is optional (one-time USD 25 developer account);
  Play then delivers updates itself.

## iPhone notes

- Free option today: open the system in Safari -> Share -> *Add to Home
  Screen*. It opens full screen and always runs the latest version.
- A real iPhone app needs an Apple Developer Program membership
  (USD 99/year) and a Mac with Xcode (or a macOS CI runner) to build and sign
  `ios/`. Distribute it through TestFlight or the App Store, which also
  handle updates. Apple may reject an app that only wraps a website, so an
  App Store release could need extra native features.
