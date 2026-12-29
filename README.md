# sMedia v2.4 — Standalone APK/Bundle Store & Automated GitHub Actions Pipeline

**sMedia** is a **100% standalone** multi-platform Android APK & split-bundle suite (**Web**, **Windows `sMedia.exe`**, **Android `sMedia.apk`**) backed by **automated GitHub Actions CI/CD pipelines** that automatically detect new releases from **Morphe**, **ReVanced**, **Morphe MicroG**, **ReVanced GmsCore**, **APKEditor**, and community patchers, build ready-to-install APKs (including **Universal Merged** profiles), publish them to **GitHub Releases**, and serve direct `.apk` download links across every platform — **no local server required**.

---

## What's New in v2.4.0

- **Full 2,570+ App Catalog Restored (Web, Desktop & Android)**
  - Previously, the Apps tab only rendered the 12 CI pipeline apps from `pipeline/build-matrix.json` and capped the patch bundle list at 400 cached / 90 displayed.
  - Added compact static `apps/web/public/apps-catalog.json` (**2,569 apps**, **971 patch bundles**, **49 featured**, **15 categories** — 1.22 MB raw / ~396 KB gzipped) automatically regenerated in CI (`build-apks.yml` via `pipeline/scripts/generate-catalog.mjs`).
  - **Apps Store** now shows a **Ready to download now** strip for CI-built APKs at the top, pins all 12 CI Pipeline apps first, and lists **every single patchable app** with category chips (with counts), instant search across names/packages/patch repos, sorting (`CI & Featured`, `Most Bundles`, `Most Popular`, `Most Patches`, `Recently Updated`, `A–Z`), pagination (**Load more**), an **App Detail Drawer** listing compatible bundles & versions, and one-click **Add to Pipeline** handoff into **Universal Merger**.
  - **Patchers** tab now displays all **971 bundles** with pagination (**Load more bundles**) and zero 400/90 truncation.
  - **Reverhost server** (`deploy/reverhost/server.mjs`) now streams gzip-compressed JSON/JS/CSS/HTML (`Vary: Accept-Encoding`).

## What's New in v2.3.0

- **Windows Installer (`sMedia-Setup.exe`)**
  - Proper NSIS installer that installs **sMedia** into `%LOCALAPPDATA%\Programs\sMedia`, registers it in **Windows Settings → Apps → Installed apps**, and creates **Start Menu** and **Desktop** shortcuts (portable `sMedia.exe` is still published alongside it).
- **Built-in Client Self-Update Checker (Desktop, Web & Android)**
  - Checks `clients.version` from `smedia-manifest.json` (with GitHub Releases fallback) on startup and on demand via **Pipeline & Settings → Check for updates** (and from the Desktop system tray menu).
  - On **Desktop**, one click downloads `sMedia-Setup.exe`, verifies the `MZ` executable header, launches the installer, and closes the running app for a clean in-place upgrade.
  - On **Android**, checks for newer `sMedia.apk` releases and installs via the native split-bundle installer.
- **CI Concurrency Protection**: Added `concurrency: { group: build-apks, cancel-in-progress: false }` and rebase retry in `build-apks.yml` so overlapping push + manual runs never collide.

## What's New in v2.2.0

- **Side-by-Side Package Renaming (`smedia.<appname>.com`)**
  - Every patchable app (YouTube → `smedia.youtube.com`, YouTube Music → `smedia.youtubemusic.com`, Reddit → `smedia.reddit.com`, TikTok → `smedia.tiktok.com`, Spotify → `smedia.spotify.com`, X → `smedia.twitter.com`, etc.) automatically installs **alongside the original app** without uninstalling or replacing it.
  - **Companions preserved**: `Morphe MicroG` (`app.morphe.android.gms`) and `ReVanced GmsCore` (`app.revanced.android.gms`) keep their exact package IDs so Google sign-in continues working seamlessly.
  - **CI Pipeline**: Uses Morphe's `Clone app` (`-OpackageName=smedia.<app>.com -OupdatePermissions=true -OupdateProviders=true`) and ReVanced's `Change package name` (`-OpackageName=smedia.<app>.com`) on the final build stage.
  - **Desktop (`sMedia.exe`)**: One-click **"Clone side-by-side as `smedia.<app>.com`"** right inside the drag-and-drop bundle modal (auto-merges `.apkm`/`.apks`/`.xapk` via APKEditor first if needed).
  - **Android (`sMedia.apk`)**: Tracks **both** installed versions simultaneously (`Original vX • sMedia vY`).

## What's New in v2.1.0

- **Full Split-Bundle Support (`.apk`, `.apkm`, `.apks`, `.xapk`)**
  - **CI Pipeline**: `pipeline/scripts/build-app.mjs` checks all 4 extensions in your `stock-apks` GitHub Release and automatically merges `.apkm` / `.apks` / `.xapk` bundles into a universal `.apk` via **REAndroid/APKEditor** before running Morphe / ReVanced patches!
  - **Desktop (`sMedia.exe`)**: Inspects splits & metadata (`info.json` / `manifest.json` / `aapt2`), merges split bundles locally to `.apk` via APKEditor, and installs multi-APK bundles directly via `adb install-multiple`.
  - **Android (`sMedia.apk`)**: Unified `SplitApkInstaller` using Android's official `PackageInstaller.Session` API handles standalone `.apk` and split `.apkm`/`.apks`/`.xapk` bundles natively!
- **Drag-and-Drop Everywhere**
  - **Web & Desktop**: Drag any `.apk`, `.apkm`, `.apks`, or `.xapk` anywhere onto the window to inspect, merge, install via ADB (Desktop), or **cache once in your GitHub `stock-apks` vault & trigger CI builds**.
  - **Android**: Open/Share `.apk`, `.apkm`, `.apks`, or `.xapk` directly into sMedia from Files/Chrome, or drag-and-drop in split-screen / tablet / DeX mode.
- **Link Auto-Loader & Downloads Auto-Watch**
  - Paste any **direct `.apk`/`.apkm`/`.apks`/`.xapk` or GitHub Release link** to auto-download, inspect (ZIP/APK magic byte check), and load immediately.
  - Paste **APKMirror / APKPure** links: sMedia respects anti-bot protections (never bypassing Cloudflare/CAPTCHAs). When a site requires browser verification, sMedia opens the authentic page in your real browser, and on **Desktop** the **Watch Downloads (`ON`)** toggle automatically detects & loads the bundle the instant your browser finishes saving it — and caches it permanently in your GitHub `stock-apks` release so you never have to download it again!

---

## Standalone Deliverables (`dist/`)

| Platform | Path | Highlights |
| :--- | :--- | :--- |
| **Web Store** | `dist/web/` | 100% static HTML/CSS/JS (`base: './'`). Drag-and-drop bundle inspector, link auto-loader, GitHub `stock-apks` uploader, Universal Merger, GitHub Pages ready. |
| **Windows Desktop** | `dist/sMedia.exe` *(or `dist/sMedia-v2.1.exe` if prior instance open)* | Standalone portable x64 Electron app. Zero embedded server, native `webUtils.getPathForFile` drag-drop, APKEditor merge, `adb install-multiple`, Downloads auto-watcher, SHA-256 verification. |
| **Android Manager** | `dist/sMedia.apk` | Signed release APK (`com.smedia.manager` v2.1.0, `versionCode: 3`). Native `PackageInstaller.Session` split-bundle installer, `ACTION_VIEW`/`ACTION_SEND` + drag-and-drop, inline link auto-loader. |

---

## Automated GitHub Actions Pipelines (`.github/workflows/`)

- `check-updates.yml` — Polls upstream patchers & companions every 6 hours and automatically triggers `build-apks.yml`.
- `build-apks.yml` — Parallel matrix with **APKEditor** split-bundle merging + **Universal Merged** multi-bundle patching; publishes APKs & `smedia-manifest.json` to `builds-latest`.
- `deploy-web.yml` — Builds & deploys static Web Store to **GitHub Pages**.
- `release-clients.yml` — Builds `sMedia.exe` (`windows-latest`) and `sMedia.apk` (`ubuntu-latest`) to `clients-latest`.

---

## One-Time GitHub Setup

1. Push this repo to GitHub and replace `"YOUR_GITHUB_USERNAME/sMedia"` in `pipeline/build-matrix.json`.
2. *(Optional)* Add signing secrets in **Settings → Secrets and variables → Actions**: `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`.
3. Create a GitHub Release tagged **`stock-apks`** and upload (or drag-and-drop straight from sMedia!) authentic `.apk`, `.apkm`, `.apks`, or `.xapk` stock files named by package (e.g. `com.google.android.youtube.apkm`).
4. Enable **Settings → Pages → Source: GitHub Actions**.
5. Connect your `owner/repo` inside **Pipeline & Settings** on Web, `sMedia.exe`, or `sMedia.apk`.
