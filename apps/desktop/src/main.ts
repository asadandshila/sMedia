import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const execFileAsync = promisify(execFile);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let downloadsWatcher: fs.FSWatcher | null = null;
const seenDownloadPaths = new Set<string>();

interface InspectedBundle {
  fileName: string;
  format: 'apk' | 'apkm' | 'apks' | 'xapk';
  fileSize: number;
  packageName: string;
  appName: string;
  versionName: string;
  versionCode?: string;
  splitCount: number;
  abis: string[];
  filePath: string;
}

function resolveDownloadsDir(): string {
  if (app.isPackaged) {
    const portableDir = path.join(
      path.dirname(process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe')),
      'downloads'
    );
    try {
      fs.mkdirSync(portableDir, { recursive: true });
      const probe = path.join(portableDir, '.write-test');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return portableDir;
    } catch {
      // fallback
    }
  }
  const fallback = path.join(app.getPath('downloads'), 'sMedia');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

function resolveResourcePaths(): { webIndex: string; iconPath: string } {
  if (app.isPackaged) {
    return {
      webIndex: path.join(process.resourcesPath, 'web', 'index.html'),
      iconPath: path.join(process.resourcesPath, 'icon.png'),
    };
  }
  return {
    webIndex: path.resolve(__dirname, '../../web/dist/index.html'),
    iconPath: path.resolve(__dirname, '../build/icon.png'),
  };
}

function findAdb(): string | null {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (sdk) {
    const candidate = path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.platform === 'win32' ? 'adb.exe' : 'adb';
}

function findAapt2(): string | null {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (sdk) {
    const btDir = path.join(sdk, 'build-tools');
    if (fs.existsSync(btDir)) {
      const versions = fs
        .readdirSync(btDir)
        .filter((d) => fs.statSync(path.join(btDir, d)).isDirectory())
        .sort()
        .reverse();
      for (const v of versions) {
        const exe = path.join(btDir, v, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2');
        if (fs.existsSync(exe)) return exe;
      }
    }
  }
  return null;
}

function findJava(): string | null {
  if (process.env.JAVA_HOME) {
    const candidate = path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.platform === 'win32' ? 'java.exe' : 'java';
}

function detectFormat(name: string): 'apk' | 'apkm' | 'apks' | 'xapk' {
  const lower = name.toLowerCase();
  if (lower.endsWith('.apkm')) return 'apkm';
  if (lower.endsWith('.apks')) return 'apks';
  if (lower.endsWith('.xapk')) return 'xapk';
  return 'apk';
}

interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  localOffset: number;
}

function readZipEntries(filePath: string): ZipEntry[] {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const tailLen = Math.min(stat.size, 65536 + 22);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd === -1) return [];
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset + cdSize > stat.size) return [];
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);

    const entries: ZipEntry[] = [];
    let pos = 0;
    while (pos + 46 <= cd.length && cd.readUInt32LE(pos) === 0x02014b50) {
      const method = cd.readUInt16LE(pos + 10);
      const compSize = cd.readUInt32LE(pos + 20);
      const nameLen = cd.readUInt16LE(pos + 28);
      const extraLen = cd.readUInt16LE(pos + 30);
      const commentLen = cd.readUInt16LE(pos + 32);
      const localOffset = cd.readUInt32LE(pos + 42);
      const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
      entries.push({ name, method, compSize, localOffset });
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function readZipEntryBuffer(filePath: string, entry: ZipEntry): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const lfh = Buffer.alloc(30);
    fs.readSync(fd, lfh, 0, 30, entry.localOffset);
    const nameLen = lfh.readUInt16LE(26);
    const extraLen = lfh.readUInt16LE(28);
    const dataOffset = entry.localOffset + 30 + nameLen + extraLen;
    const raw = Buffer.alloc(entry.compSize);
    fs.readSync(fd, raw, 0, entry.compSize, dataOffset);
    if (entry.method === 0) return raw;
    if (entry.method === 8) return zlib.inflateRawSync(raw);
    throw new Error(`Unsupported ZIP compression method ${entry.method}`);
  } finally {
    fs.closeSync(fd);
  }
}

async function inspectBundleFile(filePath: string): Promise<InspectedBundle> {
  const resolved = path.resolve(filePath);
  const stat = fs.statSync(resolved);
  const fileName = path.basename(resolved);
  const format = detectFormat(fileName);
  const fallbackName = fileName.replace(/\.(apk|apkm|apks|xapk)$/i, '');
  const verMatch = fallbackName.match(/(\d+\.\d+(?:\.\d+)*)/);
  const pkgMatch = fallbackName.match(/([a-z][a-z0-9_]*(?:\.[a-z0-9_]+){2,})/i);

  const out: InspectedBundle = {
    fileName,
    format,
    fileSize: stat.size,
    packageName: pkgMatch ? pkgMatch[1] : 'unknown.package',
    appName: fallbackName,
    versionName: verMatch ? verMatch[1] : 'unknown',
    splitCount: format === 'apk' ? 1 : 0,
    abis: [],
    filePath: resolved,
  };

  if (format === 'apk') {
    const aapt2 = findAapt2();
    if (aapt2) {
      try {
        const { stdout } = await execFileAsync(aapt2, ['dump', 'badging', resolved], {
          timeout: 15000,
          maxBuffer: 4 * 1024 * 1024,
        });
        const pm = stdout.match(/package:\s*name='([^']+)'\s*versionCode='([^']*)'\s*versionName='([^']*)'/);
        const lm = stdout.match(/application-label:'([^']*)'/);
        const am = stdout.match(/native-code:\s*(.+)/);
        if (pm) {
          out.packageName = pm[1];
          out.versionCode = pm[2];
          out.versionName = pm[3];
        }
        if (lm) out.appName = lm[1];
        if (am) out.abis = am[1].split(/\s+/).map((s) => s.replace(/^'|'$/g, '')).filter(Boolean);
      } catch {
        // fallback
      }
    }
    return out;
  }

  // Split bundle (.apkm / .apks / .xapk)
  try {
    const entries = readZipEntries(resolved);
    out.splitCount = entries.filter((e) => e.name.toLowerCase().endsWith('.apk')).length;
    const metaEntry = entries.find((e) => e.name === 'info.json' || e.name === 'manifest.json');
    if (metaEntry && metaEntry.compSize < 512 * 1024) {
      const json = JSON.parse(readZipEntryBuffer(resolved, metaEntry).toString('utf8')) as Record<string, unknown>;
      if (typeof json.pname === 'string') out.packageName = json.pname;
      if (typeof json.package_name === 'string') out.packageName = json.package_name;
      if (typeof json.app_name === 'string') out.appName = json.app_name;
      if (typeof json.name === 'string') out.appName = json.name;
      if (typeof json.release_version === 'string') out.versionName = json.release_version;
      if (typeof json.version_name === 'string') out.versionName = json.version_name;
      if (json.versioncode !== undefined) out.versionCode = String(json.versioncode);
      if (json.version_code !== undefined) out.versionCode = String(json.version_code);
      if (Array.isArray(json.arches)) out.abis = json.arches.map(String);
    }
  } catch {
    // fallback
  }
  return out;
}

async function ensureApkEditorJar(toolsDir: string): Promise<{ jarPath: string; version: string }> {
  fs.mkdirSync(toolsDir, { recursive: true });
  const existing = fs
    .readdirSync(toolsDir)
    .filter((f) => /^APKEditor-.*\.jar$/i.test(f))
    .sort()
    .reverse();
  if (existing.length > 0) {
    return { jarPath: path.join(toolsDir, existing[0]), version: existing[0].replace(/^APKEditor-|\.jar$/gi, '') };
  }

  const latestRes = await fetch('https://github.com/REAndroid/APKEditor/releases/latest', {
    redirect: 'follow',
    headers: { 'User-Agent': 'sMedia-Desktop/2.1' },
  });
  const tagMatch = latestRes.url.match(/\/releases\/tag\/([^/?#]+)/);
  if (!tagMatch) throw new Error('Could not resolve REAndroid/APKEditor release');
  const tag = decodeURIComponent(tagMatch[1]);
  const assetsHtml = await (
    await fetch(`https://github.com/REAndroid/APKEditor/releases/expanded_assets/${encodeURIComponent(tag)}`, {
      headers: { 'User-Agent': 'sMedia-Desktop/2.1' },
    })
  ).text();
  const jarMatch = assetsHtml.match(/href="(\/REAndroid\/APKEditor\/releases\/download\/[^"]+\.jar)"/);
  if (!jarMatch) throw new Error('APKEditor JAR asset not found');

  const url = `https://github.com${jarMatch[1]}`;
  const name = path.basename(jarMatch[1]);
  const dest = path.join(toolsDir, name);
  const dlRes = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'sMedia-Desktop/2.1' } });
  if (!dlRes.ok || !dlRes.body) throw new Error(`APKEditor download failed (${dlRes.status})`);
  const nodeStream = Readable.fromWeb(dlRes.body as unknown as import('node:stream/web').ReadableStream);
  await pipeline(nodeStream, fs.createWriteStream(dest));
  return { jarPath: dest, version: tag };
}

async function ensureMorpheTools(toolsDir: string): Promise<{ cliJar: string; patchesMpp: string }> {
  fs.mkdirSync(toolsDir, { recursive: true });

  const resolveAndDownload = async (repo: string, extRegex: RegExp, prefix: string): Promise<string> => {
    const existing = fs.readdirSync(toolsDir).filter((f) => f.startsWith(prefix) && extRegex.test(f)).sort().reverse();
    if (existing.length > 0) return path.join(toolsDir, existing[0]);

    const latestRes = await fetch(`https://github.com/${repo}/releases/latest`, {
      redirect: 'follow',
      headers: { 'User-Agent': 'sMedia-Desktop/2.2' },
    });
    const tagMatch = latestRes.url.match(/\/releases\/tag\/([^/?#]+)/);
    if (!tagMatch) throw new Error(`Could not resolve latest release for ${repo}`);
    const tag = decodeURIComponent(tagMatch[1]);
    const assetsHtml = await (
      await fetch(`https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`, {
        headers: { 'User-Agent': 'sMedia-Desktop/2.2' },
      })
    ).text();
    const matches = Array.from(assetsHtml.matchAll(new RegExp(`href="(/${repo}/releases/download/[^"]+)"`, 'gi'))).map(
      (m) => m[1]
    );
    const picked = matches.find((h) => extRegex.test(h));
    if (!picked) throw new Error(`No matching asset found in ${repo} ${tag}`);
    const dest = path.join(toolsDir, `${prefix}${path.basename(picked)}`);
    const dlRes = await fetch(`https://github.com${picked}`, {
      redirect: 'follow',
      headers: { 'User-Agent': 'sMedia-Desktop/2.2' },
    });
    if (!dlRes.ok || !dlRes.body) throw new Error(`Download failed (${dlRes.status}) for ${repo}`);
    const nodeStream = Readable.fromWeb(dlRes.body as unknown as import('node:stream/web').ReadableStream);
    await pipeline(nodeStream, fs.createWriteStream(dest));
    return dest;
  };

  const [cliJar, patchesMpp] = await Promise.all([
    resolveAndDownload('MorpheApp/morphe-desktop', /-all\.jar$/i, 'morphe-cli-'),
    resolveAndDownload('MorpheApp/morphe-patches', /\.mpp$/i, 'morphe-patches-'),
  ]);
  return { cliJar, patchesMpp };
}

function createWindow(webIndex: string, iconPath: string): void {
  mainWindow = new BrowserWindow({
    width: 1340,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'sMedia — APK Store & Universal Patch Pipeline',
    backgroundColor: '#0D1110',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (/^https?:\/\//i.test(targetUrl)) shell.openExternal(targetUrl);
    return { action: 'deny' };
  });
  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.loadFile(webIndex);
}

function compareSemver(a: string, b: string): number {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const DEFAULT_REPO = 'asadandshila/sMedia';

function createTray(downloadsDir: string, iconPath: string): void {
  if (!fs.existsSync(iconPath)) return;
  const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip(`sMedia v${app.getVersion()} — APK Store & Patch Pipeline`);
  const menu = Menu.buildFromTemplate([
    { label: 'Open sMedia', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
    {
      label: 'Check for Updates',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
        mainWindow?.webContents.send('update:open-check');
      },
    },
    { label: 'Open Downloads Folder', click: () => shell.openPath(downloadsDir) },
    { type: 'separator' },
    { label: 'Quit sMedia', click: () => { isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => { mainWindow?.show(); mainWindow?.focus(); });
}

async function computeSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function startDownloadsWatcher(): { watching: boolean; dir: string } {
  const userDownloads = app.getPath('downloads');
  if (downloadsWatcher) return { watching: true, dir: userDownloads };

  try {
    downloadsWatcher = fs.watch(userDownloads, { persistent: false }, (_eventType, filename) => {
      if (!filename || !/\.(apk|apkm|apks|xapk)$/i.test(filename)) return;
      const fullPath = path.join(userDownloads, filename);
      if (seenDownloadPaths.has(fullPath)) return;

      // Debounce until file size stabilizes (ignores incomplete browser downloads)
      let prevSize = -1;
      const checkTimer = setInterval(async () => {
        if (!fs.existsSync(fullPath)) {
          clearInterval(checkTimer);
          return;
        }
        try {
          const st = fs.statSync(fullPath);
          if (st.size > 0 && st.size === prevSize) {
            clearInterval(checkTimer);
            if (seenDownloadPaths.has(fullPath)) return;
            seenDownloadPaths.add(fullPath);
            const bundle = await inspectBundleFile(fullPath);
            mainWindow?.webContents.send('downloads:detected', bundle);
          } else {
            prevSize = st.size;
          }
        } catch {
          clearInterval(checkTimer);
        }
      }, 1200);
    });
    return { watching: true, dir: userDownloads };
  } catch {
    return { watching: false, dir: userDownloads };
  }
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.smedia.manager');
    const { webIndex, iconPath } = resolveResourcePaths();
    const downloadsDir = resolveDownloadsDir();
    const toolsDir = path.join(downloadsDir, 'tools');
    const stockCacheDir = path.join(downloadsDir, 'stock-cache');
    fs.mkdirSync(stockCacheDir, { recursive: true });

    ipcMain.handle('app:info', () => ({
      version: app.getVersion(),
      platform: process.platform,
      downloadsDir,
      isInstalled: !process.env.PORTABLE_EXECUTABLE_FILE,
      execPath: process.execPath,
    }));

    ipcMain.handle('update:check', async (_ev, repoArg?: string) => {
      const currentVersion = app.getVersion();
      const repo = String(repoArg || DEFAULT_REPO)
        .trim()
        .replace(/^https?:\/\/github\.com\//i, '')
        .replace(/\/+$/, '') || DEFAULT_REPO;
      const checkedAt = new Date().toISOString();

      let latestVersion = currentVersion;
      let installerUrl = `https://github.com/${repo}/releases/download/clients-latest/sMedia-Setup.exe`;
      let portableUrl = `https://github.com/${repo}/releases/download/clients-latest/sMedia.exe`;
      let androidApkUrl = `https://github.com/${repo}/releases/download/clients-latest/sMedia.apk`;
      let releaseUrl = `https://github.com/${repo}/releases/tag/clients-latest`;
      let source = 'manifest';
      let error: string | null = null;

      try {
        const res = await fetch(
          `https://raw.githubusercontent.com/${repo}/main/apps/web/public/smedia-manifest.json?t=${Date.now()}`,
          { headers: { 'User-Agent': `sMedia-Desktop/${currentVersion}` }, cache: 'no-store' }
        );
        if (res.ok) {
          const manifest = (await res.json()) as {
            clients?: {
              version?: string;
              releaseUrl?: string;
              windowsInstallerUrl?: string;
              windowsPortableUrl?: string;
              androidApkUrl?: string;
            };
          };
          if (manifest.clients?.version) {
            latestVersion = manifest.clients.version.replace(/^v/i, '');
            if (manifest.clients.releaseUrl) releaseUrl = manifest.clients.releaseUrl;
            if (manifest.clients.windowsInstallerUrl) installerUrl = manifest.clients.windowsInstallerUrl;
            if (manifest.clients.windowsPortableUrl) portableUrl = manifest.clients.windowsPortableUrl;
            if (manifest.clients.androidApkUrl) androidApkUrl = manifest.clients.androidApkUrl;
          }
        } else {
          throw new Error(`Manifest returned HTTP ${res.status}`);
        }
      } catch (err) {
        source = 'github-release';
        try {
          const relRes = await fetch(`https://api.github.com/repos/${repo}/releases/tags/clients-latest`, {
            headers: {
              'User-Agent': `sMedia-Desktop/${currentVersion}`,
              Accept: 'application/vnd.github+json',
            },
          });
          if (relRes.ok) {
            const rel = (await relRes.json()) as {
              name?: string;
              html_url?: string;
              assets?: Array<{ name: string; browser_download_url: string }>;
            };
            const verMatch = String(rel.name || '').match(/v?(\d+\.\d+\.\d+)/);
            if (verMatch) latestVersion = verMatch[1];
            if (rel.html_url) releaseUrl = rel.html_url;
            for (const asset of rel.assets || []) {
              if (asset.name.toLowerCase() === 'smedia-setup.exe') installerUrl = asset.browser_download_url;
              if (asset.name.toLowerCase() === 'smedia.exe') portableUrl = asset.browser_download_url;
              if (asset.name.toLowerCase() === 'smedia.apk') androidApkUrl = asset.browser_download_url;
            }
          } else {
            error = err instanceof Error ? err.message : `Update check returned HTTP ${relRes.status}`;
          }
        } catch {
          error = err instanceof Error ? err.message : 'Unable to reach update server.';
        }
      }

      const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
      return {
        currentVersion,
        latestVersion,
        updateAvailable,
        installerUrl,
        portableUrl,
        androidApkUrl,
        releaseUrl,
        checkedAt,
        source,
        error,
      };
    });

    ipcMain.handle('update:downloadAndInstall', async (ev, installerUrl: string) => {
      const dest = path.join(os.tmpdir(), 'sMedia-Setup-update.exe');
      const part = `${dest}.part`;

      const res = await fetch(installerUrl, {
        redirect: 'follow',
        headers: { 'User-Agent': `sMedia-Desktop/${app.getVersion()}` },
      });
      if (!res.ok || !res.body) {
        throw new Error(`Installer download failed (${res.status} ${res.statusText})`);
      }

      const totalHeader = res.headers.get('content-length');
      const total = totalHeader ? parseInt(totalHeader, 10) : null;
      let downloaded = 0;

      const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
      nodeStream.on('data', (chunk: Buffer) => {
        downloaded += chunk.length;
        const percent = total && total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0;
        ev.sender.send('update:download-progress', { percent, downloaded, total });
      });

      await pipeline(nodeStream, fs.createWriteStream(part));

      // Validate Windows PE magic bytes (MZ)
      const fd = fs.openSync(part, 'r');
      const magic = Buffer.alloc(2);
      fs.readSync(fd, magic, 0, 2, 0);
      fs.closeSync(fd);
      if (magic[0] !== 0x4d || magic[1] !== 0x5a) {
        fs.unlinkSync(part);
        throw new Error('Downloaded file is not a valid Windows executable installer.');
      }

      if (fs.existsSync(dest)) fs.unlinkSync(dest);
      fs.renameSync(part, dest);
      ev.sender.send('update:download-progress', { percent: 100, downloaded, total: downloaded });

      // Launch installer detached and quit so NSIS can replace files cleanly
      const child = spawn(dest, [], { detached: true, stdio: 'ignore' });
      child.unref();
      setTimeout(() => {
        isQuitting = true;
        app.quit();
      }, 600);
      return { ok: true, installerPath: dest };
    });

    ipcMain.handle('bundle:inspectPath', (_ev, filePath: string) => inspectBundleFile(filePath));

    ipcMain.handle('bundle:readBytes', (_ev, filePath: string) => {
      const buf = fs.readFileSync(filePath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    });

    ipcMain.handle('bundle:merge', async (_ev, filePath: string) => {
      const java = findJava();
      if (!java) throw new Error('Java 17/21+ is required to merge split bundles.');
      const editor = await ensureApkEditorJar(toolsDir);
      const base = path.basename(filePath).replace(/\.(apkm|apks|xapk)$/i, '');
      const mergedPath = path.join(downloadsDir, `${base}-merged.apk`);
      await execFileAsync(java, ['-jar', editor.jarPath, 'm', '-i', filePath, '-o', mergedPath], {
        timeout: 180000,
      });
      if (!fs.existsSync(mergedPath)) throw new Error('APKEditor did not produce a merged APK.');
      return { ok: true, mergedPath, version: editor.version };
    });

    ipcMain.handle(
      'bundle:clonePackage',
      async (_ev, payload: { filePath: string; targetPackageName: string }) => {
        const java = findJava();
        if (!java) throw new Error('Java 21+ is required to rename package names locally.');
        const pkg = String(payload.targetPackageName || '').trim();
        if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(pkg)) {
          throw new Error(`Invalid Android package name: "${pkg}"`);
        }

        let inputApk = payload.filePath;
        const tempWork = path.join(os.tmpdir(), `smedia-clone-${Date.now()}`);
        fs.mkdirSync(tempWork, { recursive: true });
        try {
          if (/\.(apkm|apks|xapk)$/i.test(inputApk)) {
            const editor = await ensureApkEditorJar(toolsDir);
            const merged = path.join(tempWork, 'merged.apk');
            await execFileAsync(java, ['-jar', editor.jarPath, 'm', '-i', inputApk, '-o', merged], {
              timeout: 180000,
            });
            inputApk = merged;
          }

          const { cliJar, patchesMpp } = await ensureMorpheTools(toolsDir);
          const clonedPath = path.join(downloadsDir, `${pkg}.apk`);
          const args = [
            '-jar', cliJar, 'patch',
            '-p', patchesMpp,
            '--exclusive',
            '-e', 'Clone app',
            `-OpackageName=${pkg}`,
            '-OupdatePermissions=true',
            '-OupdateProviders=true',
            '--force',
            '-o', clonedPath,
            '-t', path.join(tempWork, 'patch-tmp'),
            inputApk,
          ];
          await execFileAsync(java, args, {
            timeout: 300000,
            maxBuffer: 10 * 1024 * 1024,
            env: { ...process.env, MORPHE_DATA_DIR: path.join(toolsDir, 'morphe-data') },
          });
          if (!fs.existsSync(clonedPath)) {
            throw new Error('Clone app patch did not produce an output APK.');
          }
          return { ok: true, clonedPath, packageName: pkg };
        } finally {
          try { fs.rmSync(tempWork, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      }
    );

    ipcMain.handle('link:fetch', async (_ev, url: string) => {
      try {
        const res = await fetch(url, {
          redirect: 'follow',
          headers: { 'User-Agent': 'sMedia-Desktop/2.1' },
        });
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok || !res.body) {
          return {
            status: 'browser-required',
            statusCode: res.status,
            reason: `Site returned HTTP ${res.status} (anti-bot protection or interactive page).`,
            url,
          };
        }
        if (contentType.includes('text/html')) {
          return {
            status: 'browser-required',
            statusCode: res.status,
            reason: 'Link points to a web page rather than a direct APK/bundle binary.',
            url,
          };
        }

        const rawName = decodeURIComponent(new URL(res.url || url).pathname.split('/').pop() || 'bundle.apk');
        const safeName = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
        const finalName = /\.(apk|apkm|apks|xapk)$/i.test(safeName) ? safeName : `${safeName}.apk`;
        const dest = path.join(stockCacheDir, finalName);
        const part = `${dest}.part`;

        const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
        await pipeline(nodeStream, fs.createWriteStream(part));

        // Verify ZIP/APK magic bytes (PK\x03\x04)
        const fd = fs.openSync(part, 'r');
        const magic = Buffer.alloc(4);
        fs.readSync(fd, magic, 0, 4, 0);
        fs.closeSync(fd);
        if (magic[0] !== 0x50 || magic[1] !== 0x4b || magic[2] !== 0x03 || magic[3] !== 0x04) {
          fs.unlinkSync(part);
          return {
            status: 'browser-required',
            statusCode: res.status,
            reason: 'Downloaded content is not a valid APK/ZIP bundle.',
            url,
          };
        }

        if (fs.existsSync(dest)) fs.unlinkSync(dest);
        fs.renameSync(part, dest);
        const bundle = await inspectBundleFile(dest);
        return { status: 'loaded', bundle };
      } catch (err) {
        return {
          status: 'browser-required',
          statusCode: 0,
          reason: err instanceof Error ? err.message : 'Direct download failed.',
          url,
        };
      }
    });

    ipcMain.handle('downloads:setWatch', (_ev, enabled: boolean) => {
      if (enabled) return startDownloadsWatcher();
      if (downloadsWatcher) {
        downloadsWatcher.close();
        downloadsWatcher = null;
      }
      return { watching: false, dir: app.getPath('downloads') };
    });

    ipcMain.handle(
      'apk:download',
      async (
        ev,
        payload: { id: string; url: string; fileName: string; expectedSha256?: string | null }
      ) => {
        const safeName = payload.fileName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
        const dest = path.join(downloadsDir, safeName);
        const part = `${dest}.part`;

        const res = await fetch(payload.url, {
          redirect: 'follow',
          headers: { 'User-Agent': 'sMedia-Desktop/2.1' },
        });
        if (!res.ok || !res.body) throw new Error(`Download failed (${res.status} ${res.statusText})`);
        const totalHeader = res.headers.get('content-length');
        const total = totalHeader ? parseInt(totalHeader, 10) : null;
        let downloaded = 0;

        const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
        nodeStream.on('data', (chunk: Buffer) => {
          downloaded += chunk.length;
          const percent = total && total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0;
          ev.sender.send('apk:download-progress', { id: payload.id, percent, downloaded, total });
        });

        await pipeline(nodeStream, fs.createWriteStream(part));
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
        fs.renameSync(part, dest);
        ev.sender.send('apk:download-progress', { id: payload.id, percent: 100, downloaded, total: downloaded });

        const sha256 = await computeSha256(dest);
        const shaVerified = payload.expectedSha256
          ? sha256.toLowerCase() === payload.expectedSha256.toLowerCase()
          : null;

        return { ok: true, filePath: dest, sha256, shaVerified };
      }
    );

    ipcMain.handle('adb:devices', async () => {
      const adb = findAdb();
      if (!adb) return { available: false, devices: [] };
      try {
        const { stdout } = await execFileAsync(adb, ['devices', '-l'], { timeout: 8000 });
        const lines = stdout.split(/\r?\n/).slice(1);
        const devices = [];
        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;
          const parts = line.split(/\s+/);
          if (parts.length < 2) continue;
          const modelMatch = line.match(/model:([^\s]+)/);
          devices.push({
            serial: parts[0],
            state: parts[1],
            model: modelMatch ? modelMatch[1].replace(/_/g, ' ') : parts[0],
            abi: null,
          });
        }
        return { available: true, devices };
      } catch {
        return { available: false, devices: [] };
      }
    });

    ipcMain.handle('adb:install', async (_ev, payload: { serial: string; filePath: string }) => {
      const adb = findAdb();
      if (!adb) return { ok: false, output: 'ADB not found on this PC.' };
      try {
        const { stdout, stderr } = await execFileAsync(
          adb,
          ['-s', payload.serial, 'install', '-r', '-d', payload.filePath],
          { timeout: 180000 }
        );
        const out = `${stdout}\n${stderr}`.trim();
        return { ok: /Success/i.test(out), output: out };
      } catch (err) {
        return { ok: false, output: err instanceof Error ? err.message : String(err) };
      }
    });

    ipcMain.handle('adb:installBundle', async (_ev, payload: { serial: string; filePath: string }) => {
      const adb = findAdb();
      if (!adb) return { ok: false, output: 'ADB not found on this PC.' };
      const fmt = detectFormat(payload.filePath);
      if (fmt === 'apk') {
        try {
          const { stdout, stderr } = await execFileAsync(
            adb,
            ['-s', payload.serial, 'install', '-r', '-d', payload.filePath],
            { timeout: 180000 }
          );
          const out = `${stdout}\n${stderr}`.trim();
          return { ok: /Success/i.test(out), output: out };
        } catch (err) {
          return { ok: false, output: err instanceof Error ? err.message : String(err) };
        }
      }

      // Extract inner split APKs and run adb install-multiple
      const tempDir = path.join(os.tmpdir(), `smedia-splits-${Date.now()}`);
      fs.mkdirSync(tempDir, { recursive: true });
      try {
        const entries = readZipEntries(payload.filePath).filter((e) => e.name.toLowerCase().endsWith('.apk'));
        if (entries.length === 0) {
          return { ok: false, output: `No inner .apk split files found inside ${path.basename(payload.filePath)}` };
        }
        const splitPaths: string[] = [];
        for (let i = 0; i < entries.length; i++) {
          const buf = readZipEntryBuffer(payload.filePath, entries[i]);
          const outPath = path.join(tempDir, `split-${i}-${path.basename(entries[i].name)}`);
          fs.writeFileSync(outPath, buf);
          splitPaths.push(outPath);
        }
        const { stdout, stderr } = await execFileAsync(
          adb,
          ['-s', payload.serial, 'install-multiple', '-r', '-d', ...splitPaths],
          { timeout: 240000 }
        );
        const out = `${stdout}\n${stderr}`.trim();
        return { ok: /Success/i.test(out), output: out };
      } catch (err) {
        return { ok: false, output: err instanceof Error ? err.message : String(err) };
      } finally {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    });

    ipcMain.handle('shell:openDownloads', () => shell.openPath(downloadsDir));

    ipcMain.handle('dialog:pickImage', async () => {
      if (!mainWindow) return null;
      const res = await dialog.showOpenDialog(mainWindow, {
        title: 'Choose Custom App Logo (PNG / JPG / WebP)',
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      });
      if (res.canceled || !res.filePaths[0]) return null;
      const filePath = res.filePaths[0];
      const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'png';
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      const b64 = fs.readFileSync(filePath).toString('base64');
      return { filePath, dataUrl: `data:${mime};base64,${b64}` };
    });

    ipcMain.handle(
      'build:customApk',
      async (
        ev,
        payload: {
          id: string;
          packageName: string;
          patchedPackageName: string;
          sideBySide: boolean;
          name: string;
          customAppName?: string;
          customIconUrl?: string;
          category: string;
          recommendedVersion: string;
          stripLibs?: string;
          force: boolean;
          exclusive: boolean;
          bundles: string[];
          includePatches: string[];
          excludePatches: string[];
          options: Record<string, string>;
        }
      ) => {
        const sendLog = (line: string) => {
          ev.sender.send('build:log', line);
        };
        const java = findJava();
        if (!java) {
          return { ok: false, error: 'Java 17/21+ is required to build APKs locally. Install OpenJDK or Android Studio.' };
        }
        const scriptPath = app.isPackaged
          ? path.join(process.resourcesPath, 'pipeline', 'build-app.mjs')
          : path.resolve(__dirname, '../../../pipeline/scripts/build-app.mjs');
        if (!fs.existsSync(scriptPath)) {
          return { ok: false, error: `Local pipeline script not found: ${scriptPath}` };
        }

        const customOutDir = path.join(downloadsDir, 'custom-builds');
        const customCacheDir = path.join(downloadsDir, 'pipeline-cache');
        fs.mkdirSync(customOutDir, { recursive: true });
        fs.mkdirSync(customCacheDir, { recursive: true });

        let resolvedIcon = payload.customIconUrl || '';
        if (resolvedIcon === './logo.png') {
          resolvedIcon = app.isPackaged
            ? path.join(process.resourcesPath, 'icon.png')
            : path.resolve(__dirname, '../build/icon.png');
        }

        const cfgPath = path.join(os.tmpdir(), `smedia-custom-${Date.now()}.json`);
        const cfg = {
          id: payload.id || 'custom',
          packageName: payload.packageName,
          patchedPackageName: payload.patchedPackageName,
          sideBySide: payload.sideBySide,
          name: payload.name,
          customAppName: payload.customAppName || undefined,
          customIconUrl: resolvedIcon || undefined,
          category: payload.category || 'Custom',
          recommendedVersion: payload.recommendedVersion || 'latest',
          stockSource: {
            type: 'stock-release-tag',
            assetName: `${payload.packageName}.apk`,
            autoFetch: true,
          },
          variants: [
            {
              id: 'custom',
              label: payload.customAppName || 'Custom Build',
              patcher: 'universal',
              sideBySide: payload.sideBySide,
              customAppName: payload.customAppName || undefined,
              customIconUrl: resolvedIcon || undefined,
              stages: [
                {
                  engine: 'morphe',
                  bundles: payload.bundles,
                  continueOnError: true,
                  stripLibs: payload.stripLibs || undefined,
                  force: Boolean(payload.force),
                  exclusive: Boolean(payload.exclusive),
                  includePatches: payload.includePatches || [],
                  excludePatches: payload.excludePatches || [],
                  options: payload.options || {},
                },
              ],
            },
          ],
        };
        fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

        const javaHome =
          process.env.JAVA_HOME ||
          (java.toLowerCase().endsWith('\\bin\\java.exe') ? path.dirname(path.dirname(java)) : '');
        const androidHome =
          process.env.ANDROID_HOME ||
          process.env.ANDROID_SDK_ROOT ||
          (fs.existsSync('D:\\AppData\\Android\\SDK') ? 'D:\\AppData\\Android\\SDK' : '');

        sendLog(`Using Node runtime (embedded) + Java: ${java}`);
        if (androidHome) sendLog(`Using Android SDK: ${androidHome}`);

        try {
          await new Promise<void>((resolve, reject) => {
            const child = spawn(
              process.execPath,
              [scriptPath, '--config-json', cfgPath, '--out-dir', customOutDir, '--cache-dir', customCacheDir],
              {
                env: {
                  ...process.env,
                  ELECTRON_RUN_AS_NODE: '1',
                  ...(javaHome ? { JAVA_HOME: javaHome } : {}),
                  ...(androidHome ? { ANDROID_HOME: androidHome } : {}),
                },
                shell: false,
              }
            );
            child.stdout.on('data', (d) => {
              for (const line of String(d).split(/\r?\n/)) if (line.trim()) sendLog(line);
            });
            child.stderr.on('data', (d) => {
              for (const line of String(d).split(/\r?\n/)) if (line.trim()) sendLog(line);
            });
            child.on('error', reject);
            child.on('close', (code) => {
              if (code === 0) resolve();
              else reject(new Error(`Custom build exited with code ${code}`));
            });
          });

          const metaFile = path.join(customOutDir, `${cfg.id}-custom.meta.json`);
          if (fs.existsSync(metaFile)) {
            const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as {
              status?: string;
              fileName?: string;
              patchedPackageName?: string;
              version?: string;
              appLabel?: string;
              fileSize?: number;
              abis?: string[];
              signatureVerified?: boolean;
              note?: string;
            };
            if (meta.status === 'ready' && meta.fileName) {
              return {
                ok: true,
                outputPath: path.join(customOutDir, meta.fileName),
                packageName: meta.patchedPackageName || payload.patchedPackageName,
                versionName: meta.version || payload.recommendedVersion,
                appLabel: meta.appLabel || payload.customAppName || payload.name,
                fileSize: meta.fileSize || 0,
                abis: meta.abis || [],
                signatureVerified: Boolean(meta.signatureVerified),
              };
            }
            return { ok: false, error: meta.note || 'Build did not produce an APK.' };
          }
          return { ok: false, error: 'Build completed without metadata output.' };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        } finally {
          try { fs.unlinkSync(cfgPath); } catch { /* ignore */ }
        }
      }
    );

    const getDirStats = (dirPath: string): { bytes: number; files: number } => {
      if (!fs.existsSync(dirPath)) return { bytes: 0, files: 0 };
      let bytes = 0;
      let files = 0;
      const walk = (d: string) => {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(d, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          const full = path.join(d, e.name);
          if (e.isDirectory()) walk(full);
          else {
            try {
              bytes += fs.statSync(full).size;
              files += 1;
            } catch {
              // ignore transient file
            }
          }
        }
      };
      walk(dirPath);
      return { bytes, files };
    };

    const readCacheStats = () => {
      const pCache = path.join(downloadsDir, 'pipeline-cache');
      const engines = getDirStats(path.join(pCache, 'engines'));
      const tools = getDirStats(path.join(pCache, 'tools'));
      return {
        stock: getDirStats(path.join(pCache, 'stock')),
        bundles: getDirStats(path.join(pCache, 'bundles')),
        enginesTools: { bytes: engines.bytes + tools.bytes, files: engines.files + tools.files },
        work: getDirStats(path.join(pCache, 'work')),
        customBuilds: getDirStats(path.join(downloadsDir, 'custom-builds')),
        cacheRoot: pCache,
      };
    };

    ipcMain.handle('system:hardwareInfo', () => {
      const cpus = os.cpus();
      return {
        cpuModel: cpus[0]?.model?.trim() || 'Unknown CPU',
        cpuCores: cpus.length || 1,
        totalMemBytes: os.totalmem(),
        freeMemBytes: os.freemem(),
        gpuStatus: app.getGPUFeatureStatus(),
        recommendedParallelDownloads: Math.min(4, Math.max(2, Math.floor((cpus.length || 2) / 2))),
      };
    });

    ipcMain.handle('cache:stats', () => readCacheStats());

    ipcMain.handle('cache:clear', (_ev, scope: 'work' | 'stock' | 'all-cache') => {
      const pCache = path.join(downloadsDir, 'pipeline-cache');
      if (scope === 'work') {
        fs.rmSync(path.join(pCache, 'work'), { recursive: true, force: true });
      } else if (scope === 'stock') {
        fs.rmSync(path.join(pCache, 'stock'), { recursive: true, force: true });
      } else if (scope === 'all-cache') {
        fs.rmSync(pCache, { recursive: true, force: true });
      }
      return readCacheStats();
    });

    ipcMain.handle('builds:listLocal', () => {
      const customOutDir = path.join(downloadsDir, 'custom-builds');
      if (!fs.existsSync(customOutDir)) return [];
      const metaByFile = new Map<string, Record<string, unknown>>();
      for (const f of fs.readdirSync(customOutDir)) {
        if (!f.endsWith('.meta.json')) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(customOutDir, f), 'utf8')) as Record<string, unknown>;
          if (typeof parsed.fileName === 'string') {
            metaByFile.set(parsed.fileName, { ...parsed, _metaPath: path.join(customOutDir, f) });
          }
        } catch {
          // ignore malformed meta
        }
      }
      const items = [];
      for (const f of fs.readdirSync(customOutDir)) {
        if (!f.toLowerCase().endsWith('.apk')) continue;
        const full = path.join(customOutDir, f);
        let st: fs.Stats;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        const meta = metaByFile.get(f);
        items.push({
          fileName: f,
          filePath: full,
          fileSize: st.size,
          modifiedAt: st.mtime.toISOString(),
          appName: typeof meta?.appName === 'string' ? meta.appName : f.replace(/\.apk$/i, ''),
          appLabel: typeof meta?.appLabel === 'string' ? meta.appLabel : (typeof meta?.appName === 'string' ? meta.appName : f),
          packageName: typeof meta?.patchedPackageName === 'string' ? meta.patchedPackageName : (typeof meta?.packageName === 'string' ? meta.packageName : ''),
          originalPackageName: typeof meta?.originalPackageName === 'string' ? meta.originalPackageName : (typeof meta?.packageName === 'string' ? meta.packageName : ''),
          sideBySide: Boolean(meta?.sideBySide),
          version: typeof meta?.version === 'string' ? meta.version : 'custom',
          abis: Array.isArray(meta?.abis) ? meta.abis.map(String) : [],
          signatureVerified: Boolean(meta?.signatureVerified),
          v2Signed: Boolean(meta?.v2Signed),
          v3Signed: Boolean(meta?.v3Signed),
          signerSha256: typeof meta?.signerSha256 === 'string' ? meta.signerSha256 : null,
        });
      }
      items.sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime());
      return items;
    });

    ipcMain.handle('builds:deleteLocal', (_ev, filePath: string) => {
      const customOutDir = path.resolve(downloadsDir, 'custom-builds');
      const resolved = path.resolve(String(filePath || ''));
      if (!resolved.startsWith(customOutDir + path.sep)) {
        return { ok: false, error: 'Refused to delete file outside custom-builds directory.' };
      }
      const targetName = path.basename(resolved);
      if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
      // Remove matching meta.json if it references this APK
      if (fs.existsSync(customOutDir)) {
        for (const f of fs.readdirSync(customOutDir)) {
          if (!f.endsWith('.meta.json')) continue;
          const mp = path.join(customOutDir, f);
          try {
            const parsed = JSON.parse(fs.readFileSync(mp, 'utf8')) as { fileName?: string };
            if (parsed.fileName === targetName) fs.unlinkSync(mp);
          } catch {
            // ignore
          }
        }
      }
      return { ok: true };
    });

    ipcMain.handle('dialog:saveJson', async (_ev, payload: { fileName: string; content: string }) => {
      if (!mainWindow) return false;
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save Universal Merge Recipe',
        defaultPath: payload.fileName,
        filters: [{ name: 'JSON Files', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return false;
      fs.writeFileSync(result.filePath, payload.content, 'utf8');
      return true;
    });

    ipcMain.handle('shell:revealFile', (_ev, filePath: string) => {
      if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
    });

    ipcMain.handle('shell:openExternal', (_ev, targetUrl: string) => {
      if (/^https?:\/\//i.test(targetUrl)) shell.openExternal(targetUrl);
    });

    createWindow(webIndex, iconPath);
    createTray(downloadsDir, iconPath);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (downloadsWatcher) {
      downloadsWatcher.close();
      downloadsWatcher = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) app.quit();
  });
}
