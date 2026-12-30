import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { downloadFile, resolveLatestRelease } from './github-utils.mjs';

export function findSdkBuildTool(toolBaseName) {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.platform === 'win32' ? 'D:\\AppData\\Android\\SDK' : '/usr/local/lib/android/sdk',
  ].filter(Boolean);
  for (const sdkRoot of candidates) {
    const btDir = path.join(sdkRoot, 'build-tools');
    if (!fs.existsSync(btDir)) continue;
    const vers = fs.readdirSync(btDir).sort().reverse();
    for (const v of vers) {
      for (const ext of process.platform === 'win32' ? ['.exe', '.bat', ''] : ['']) {
        const cand = path.join(btDir, v, `${toolBaseName}${ext}`);
        if (fs.existsSync(cand)) return cand;
      }
    }
  }
  return null;
}

export function findJava() {
  if (process.env.JAVA_HOME) {
    const bin = path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (fs.existsSync(bin)) return bin;
  }
  return 'java';
}

/**
 * Adaptive multi-core JVM flags for DEX/ARSC patching, APKEditor, and signing.
 * Scales G1GC threads and heap cap dynamically to host CPU/RAM.
 */
export function getJvmTuningArgs() {
  const totalMb = Math.floor(os.totalmem() / (1024 * 1024));
  const heapMb = Math.max(1536, Math.min(4096, Math.floor(totalMb * 0.4)));
  const gcThreads = Math.max(2, Math.min(8, os.cpus().length || 2));
  return ['-XX:+UseG1GC', `-XX:ParallelGCThreads=${gcThreads}`, '-XX:+TieredCompilation', `-Xmx${heapMb}m`];
}

function findKeytool() {
  if (process.env.JAVA_HOME) {
    const bin = path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool');
    if (fs.existsSync(bin)) return bin;
  }
  return 'keytool';
}

/**
 * Resolves a persistent signing keystore so every APK built by sMedia shares one
 * consistent certificate across updates (preventing signature-mismatch errors).
 * - Uses provided/CI keystore when present.
 * - Otherwise creates & permanently reuses ~/.smedia/smedia-signing.jks (PKCS12, RSA-2048, ~27 years).
 */
export function ensurePersistentKeystore({
  keystorePath = null,
  keystorePass = '',
  keyAlias = '',
  keyPass = '',
} = {}) {
  if (keystorePath && fs.existsSync(keystorePath)) {
    const ksPass = String(keystorePass || 'smedia123456').trim();
    return {
      keystorePath,
      keystorePass: ksPass,
      keyAlias: String(keyAlias || 'smedia').trim(),
      keyPass: String(keyPass || ksPass).trim(),
      isPersistent: true,
    };
  }

  const smediaDir = path.join(os.homedir(), '.smedia');
  const ksFile = path.join(smediaDir, 'smedia-signing.jks');
  const cfgFile = path.join(smediaDir, 'signing-config.json');
  fs.mkdirSync(smediaDir, { recursive: true });

  if (fs.existsSync(ksFile) && fs.existsSync(cfgFile)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      if (cfg.keystorePass && cfg.keyAlias) {
        return {
          keystorePath: ksFile,
          keystorePass: cfg.keystorePass,
          keyAlias: cfg.keyAlias,
          keyPass: cfg.keyPass || cfg.keystorePass,
          isPersistent: true,
        };
      }
    } catch {
      // Fall through and check/create cleanly if config was corrupted
    }
  }

  // Never overwrite an existing keystore whose config exists; generate fresh PKCS12 once per machine
  const genPass = crypto.randomBytes(18).toString('base64url');
  const alias = 'smedia';
  if (fs.existsSync(ksFile)) {
    const backup = `${ksFile}.${Date.now()}.bak`;
    try { fs.renameSync(ksFile, backup); } catch { /* ignore */ }
  }
  execFileSync(
    findKeytool(),
    [
      '-genkeypair', '-noprompt',
      '-storetype', 'PKCS12',
      '-keystore', ksFile,
      '-storepass', genPass,
      '-keypass', genPass,
      '-alias', alias,
      '-keyalg', 'RSA',
      '-keysize', '2048',
      '-validity', '10000',
      '-dname', 'CN=sMedia Local Signing, OU=Personal, O=sMedia, L=Local, ST=NA, C=US',
    ],
    { stdio: 'ignore' }
  );
  fs.writeFileSync(
    cfgFile,
    JSON.stringify({ keystorePass: genPass, keyAlias: alias, keyPass: genPass, createdAt: new Date().toISOString() }, null, 2) + '\n',
    { encoding: 'utf8', mode: 0o600 }
  );
  console.log(`Initialized persistent signing keystore: ${ksFile}`);
  return {
    keystorePath: ksFile,
    keystorePass: genPass,
    keyAlias: alias,
    keyPass: genPass,
    isPersistent: true,
  };
}

function redactArgs(args) {
  const secretFlags = new Set(['--keystore-password', '--keystore-entry-password', '--ks-pass', '--key-pass']);
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (secretFlags.has(a)) {
      out.push(a);
      if (i + 1 < args.length) {
        out.push('***REDACTED***');
        i += 1;
      }
    } else if (/^(--keystore-password|--keystore-entry-password|--ks-pass|--key-pass)=/.test(a)) {
      out.push(`${a.split('=')[0]}=***REDACTED***`);
    } else if (/^pass:/.test(a)) {
      out.push('pass:***REDACTED***');
    } else {
      out.push(a);
    }
  }
  return out;
}

function runCommand(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: 'inherit', shell: false });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(bin)} exited with code ${code} (${redactArgs(args).slice(0, 6).join(' ')})`));
    });
  });
}

function escapeXmlAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function registerMipmapInPublicXml(decDir, resNames) {
  const resRoot = path.join(decDir, 'resources');
  const pkgDir = fs.existsSync(resRoot)
    ? fs.readdirSync(resRoot).find((d) => fs.statSync(path.join(resRoot, d)).isDirectory())
    : null;
  const pubPath = pkgDir ? path.join(resRoot, pkgDir, 'res', 'values', 'public.xml') : path.join(decDir, 'res', 'values', 'public.xml');
  if (!fs.existsSync(pubPath)) {
    throw new Error(`values/public.xml not found at ${pubPath}`);
  }
  let xml = fs.readFileSync(pubPath, 'utf8');
  const existing = new Set();
  let mipmapTypeHex = null;
  let maxEntry = -1;
  let maxType = 0x01;

  for (const m of xml.matchAll(/<public\s+id="0x7f([0-9a-fA-F]{2})([0-9a-fA-F]{4})"\s+type="([^"]+)"\s+name="([^"]+)"/g)) {
    const tVal = parseInt(m[1], 16);
    const eVal = parseInt(m[2], 16);
    if (tVal > maxType) maxType = tVal;
    if (m[3] === 'mipmap') {
      mipmapTypeHex = m[1].toLowerCase();
      if (eVal > maxEntry) maxEntry = eVal;
      existing.add(m[4]);
    }
  }

  if (!mipmapTypeHex) {
    mipmapTypeHex = (maxType + 1).toString(16).padStart(2, '0');
    maxEntry = -1;
  }

  const additions = [];
  for (const name of resNames) {
    if (existing.has(name)) continue;
    maxEntry += 1;
    const idHex = `0x7f${mipmapTypeHex}${maxEntry.toString(16).padStart(4, '0')}`;
    additions.push(`  <public id="${idHex}" type="mipmap" name="${name}" />`);
  }

  if (additions.length > 0) {
    xml = xml.replace(/<\/resources>/, `${additions.join('\n')}\n</resources>`);
    fs.writeFileSync(pubPath, xml, 'utf8');
  }
}
function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

/**
 * Resolves a custom icon PNG buffer from either:
 * - local file path
 * - data:image/...;base64,... URL
 * - http(s)://... URL
 */
async function resolveIconFile(iconSource, destPng) {
  if (!iconSource) return false;
  const src = String(iconSource).trim();
  if (!src) return false;

  if (src.startsWith('data:image/')) {
    const m = src.match(/^data:image\/[^;]+;base64,(.+)$/s);
    if (!m) return false;
    fs.writeFileSync(destPng, Buffer.from(m[1], 'base64'));
    return true;
  }
  if (/^https?:\/\//i.test(src)) {
    await downloadFile(src, destPng, 1);
    return fs.existsSync(destPng) && fs.statSync(destPng).size > 64;
  }
  const abs = path.resolve(src);
  if (fs.existsSync(abs)) {
    fs.copyFileSync(abs, destPng);
    return true;
  }
  return false;
}

function ensurePythonPillow() {
  for (const py of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      execFileSync(py, ['-c', 'import PIL.Image'], { stdio: 'ignore' });
      return py;
    } catch {
      // try next
    }
  }
  return null;
}

function generateAdaptiveIconPack(pyBin, srcImage, outDir) {
  const script = `
import os, sys
from PIL import Image

src = sys.argv[1]
out_dir = sys.argv[2]
im = Image.open(src).convert("RGBA")

# Fit inside adaptive icon safe zone (72/108 = 66% center) over matching background
def make_fg(size):
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner = int(size * 0.72)
    fit = im.copy()
    fit.thumbnail((inner, inner), Image.Resampling.LANCZOS)
    x = (size - fit.width) // 2
    y = (size - fit.height) // 2
    canvas.paste(fit, (x, y), fit)
    return canvas

def make_bg(size):
    # Pick corner pixel if opaque, else Botanical Obsidian dark
    px = im.getpixel((0, 0))
    color = (px[0], px[1], px[2], 255) if px[3] > 200 else (13, 17, 16, 255)
    return Image.new("RGBA", (size, size), color)

def make_full(size):
    canvas = Image.new("RGBA", (size, size), (13, 17, 16, 255))
    fit = im.copy()
    fit.thumbnail((size, size), Image.Resampling.LANCZOS)
    x = (size - fit.width) // 2
    y = (size - fit.height) // 2
    canvas.paste(fit, (x, y), fit)
    return canvas

dpis = {
    "mipmap-mdpi": (108, 48),
    "mipmap-hdpi": (162, 72),
    "mipmap-xhdpi": (216, 96),
    "mipmap-xxhdpi": (324, 144),
    "mipmap-xxxhdpi": (432, 192),
}
for folder, (adaptive_sz, legacy_sz) in dpis.items():
    d = os.path.join(out_dir, folder)
    os.makedirs(d, exist_ok=True)
    make_fg(adaptive_sz).save(os.path.join(d, "morphe_adaptive_foreground_custom.png"), "PNG")
    make_bg(adaptive_sz).save(os.path.join(d, "morphe_adaptive_background_custom.png"), "PNG")
    make_full(legacy_sz).save(os.path.join(d, "smedia_custom_launcher.png"), "PNG")
    make_full(adaptive_sz).save(os.path.join(d, "smedia_custom_adaptive.png"), "PNG")
print("OK")
`;
  execFileSync(pyBin, ['-c', script, srcImage, outDir], { stdio: ['ignore', 'pipe', 'pipe'] });
}

export async function buildMorpheCustomIconDir(iconSource, workDir) {
  const py = ensurePythonPillow();
  if (!py) {
    console.log('Python Pillow not available; skipping Morphe custom icon folder generation.');
    return null;
  }
  const srcImg = path.join(workDir, 'custom-icon-src.img');
  const ok = await resolveIconFile(iconSource, srcImg);
  if (!ok) return null;
  const packDir = path.join(workDir, 'morphe-custom-icon');
  fs.mkdirSync(packDir, { recursive: true });
  generateAdaptiveIconPack(py, srcImg, packDir);
  return packDir;
}

/**
 * Universally replaces an APK's Android launcher name (android:label), launcher icon,
 * and/or package name (side-by-side cloning with provider & custom permission deduplication)
 * using APKEditor XML decode with -dex (keeps all DEX bytecode untouched) + zipalign + apksigner v2/v3.
 */
function expandRelativeAndroidAttr(tagXml, attrName, origPkg) {
  const re = new RegExp(`(\\b${attrName}=")([^"]+)(")`, 'g');
  return tagXml.replace(re, (full, prefix, val, suffix) => {
    if (val.startsWith('.')) return `${prefix}${origPkg}${val}${suffix}`;
    if (!val.includes('.') && !val.includes(':') && !val.startsWith('@') && !val.startsWith('?') && /^[A-Za-z_][A-Za-z0-9_$]*$/.test(val)) {
      return `${prefix}${origPkg}.${val}${suffix}`;
    }
    return full;
  });
}

function applyUniversalPackageClone(manifestXml, decDir, origPkg, targetPkg) {
  let xml = manifestXml;

  // 1. Expand relative component names FIRST (before changing <manifest package="...">)
  const componentTags = ['application', 'activity', 'activity-alias', 'service', 'receiver', 'provider', 'instrumentation'];
  const componentAttrs = ['android:name', 'android:targetActivity', 'android:backupAgent', 'android:appComponentFactory', 'android:manageSpaceActivity'];
  const openTagRe = new RegExp(`<(${componentTags.join('|')})\\b[^>]*>`, 'g');
  xml = xml.replace(openTagRe, (openTag) => {
    let updated = openTag;
    for (const attr of componentAttrs) {
      updated = expandRelativeAndroidAttr(updated, attr, origPkg);
    }
    return updated;
  });

  // 2. Rename <manifest package="origPkg"> -> targetPkg & strip android:sharedUserId
  const escapedOrig = origPkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  xml = xml.replace(
    new RegExp(`(<manifest\\b[^>]*?)\\bpackage="${escapedOrig}"`),
    `$1package="${targetPkg}"`
  );
  xml = xml.replace(/(<manifest\b[^>]*?)\s+android:sharedUserId="[^"]*"/, '$1');

  // 3. Update android:taskAffinity="origPkg" -> targetPkg
  xml = xml.replace(
    new RegExp(`(\\bandroid:taskAffinity=")${escapedOrig}(")`, 'g'),
    `$1${targetPkg}$2`
  );

  // 4. Deduplicate ALL <provider android:authorities="..."> (split by ';')
  let providerCount = 0;
  xml = xml.replace(/(<provider\b[^>]*?\bandroid:authorities=")([^"]+)(")/g, (_full, pre, rawAuths, post) => {
    const updatedAuths = rawAuths
      .split(';')
      .map((seg) => seg.trim())
      .filter(Boolean)
      .map((auth) => {
        providerCount += 1;
        if (auth.includes(origPkg)) return auth.split(origPkg).join(targetPkg);
        return `${targetPkg}.smedia.${auth}`;
      })
      .join(';');
    return `${pre}${updatedAuths}${post}`;
  });

  // 5. Deduplicate ALL custom <permission android:name="..."> declared by the APK
  const permMap = new Map();
  for (const m of xml.matchAll(/<permission\b[^>]*?\bandroid:name="([^"]+)"/g)) {
    const oldPerm = m[1];
    if (!oldPerm || oldPerm.startsWith('android.permission.') || oldPerm.startsWith('com.android.')) continue;
    const newPerm = oldPerm.includes(origPkg)
      ? oldPerm.split(origPkg).join(targetPkg)
      : `${targetPkg}.perm.${oldPerm}`;
    if (newPerm !== oldPerm) permMap.set(oldPerm, newPerm);
  }
  for (const [oldPerm, newPerm] of permMap.entries()) {
    xml = xml.split(`"${oldPerm}"`).join(`"${newPerm}"`);
  }

  // 6. Optionally update resources/<pkgDir>/package-info.json "name" (revert cleanly if APKEditor fails)
  const pkgInfoBackups = [];
  const resRoot = path.join(decDir, 'resources');
  if (fs.existsSync(resRoot)) {
    for (const d of fs.readdirSync(resRoot)) {
      const fullDir = path.join(resRoot, d);
      if (!fs.statSync(fullDir).isDirectory()) continue;
      const pkgInfoPath = path.join(fullDir, 'package-info.json');
      if (!fs.existsSync(pkgInfoPath)) continue;
      try {
        const raw = fs.readFileSync(pkgInfoPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.name === origPkg) {
          pkgInfoBackups.push({ filePath: pkgInfoPath, original: raw });
          parsed.name = targetPkg;
          fs.writeFileSync(pkgInfoPath, JSON.stringify(parsed, null, 2), 'utf8');
        }
      } catch {
        // leave untouched
      }
    }
  }

  console.log(
    `Applied universal side-by-side package clone: ${origPkg} -> ${targetPkg} (${providerCount} provider authorities, ${permMap.size} custom permissions deduplicated).`
  );
  return { xml, pkgInfoBackups };
}

export async function customizeApkBranding({
  inputApk,
  outputApk,
  apkEditorJar,
  customAppName,
  customIconSource,
  originalPackageName = '',
  targetPackageName = '',
  keystorePath = null,
  keystorePass = '',
  keyAlias = '',
  keyPass = '',
  workDir = null,
}) {
  const wantName = Boolean(customAppName && String(customAppName).trim());
  const wantIcon = Boolean(customIconSource && String(customIconSource).trim());
  const origPkg = String(originalPackageName || '').trim();
  const targetPkg = String(targetPackageName || '').trim();
  const wantClone = Boolean(origPkg && targetPkg && origPkg !== targetPkg);
  if (!wantName && !wantIcon && !wantClone) {
    return { modified: false, didChangeName: false, didChangeIcon: false, didClone: false, outputApk: inputApk };
  }

  const tempRoot = workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'smedia-brand-'));
  const decDir = path.join(tempRoot, 'dec');
  const unsignedApk = path.join(tempRoot, 'rebuilt-unsigned.apk');
  const alignedApk = path.join(tempRoot, 'rebuilt-aligned.apk');
  fs.rmSync(decDir, { recursive: true, force: true });

  const javaBin = findJava();
  let didChangeName = false;
  let didChangeIcon = false;
  let didClone = false;
  let pkgInfoBackups = [];

  try {
    console.log(
      `Decoding APK resources with APKEditor (-t xml -dex) for ${[wantClone && 'side-by-side clone', wantName && 'custom name', wantIcon && 'custom icon'].filter(Boolean).join(' + ')}...`
    );
    await runCommand(javaBin, [...getJvmTuningArgs(), '-jar', apkEditorJar, 'd', '-t', 'xml', '-dex', '-no-cache', '-f', '-i', inputApk, '-o', decDir]);

    const manifestPath = path.join(decDir, 'AndroidManifest.xml');
    if (!fs.existsSync(manifestPath)) {
      throw new Error('APKEditor decode did not produce AndroidManifest.xml');
    }
    let manifestXml = fs.readFileSync(manifestPath, 'utf8');

    // 0. Universal side-by-side package clone (runs BEFORE branding edits)
    if (wantClone) {
      const cloneRes = applyUniversalPackageClone(manifestXml, decDir, origPkg, targetPkg);
      manifestXml = cloneRes.xml;
      pkgInfoBackups = cloneRes.pkgInfoBackups;
      didClone = true;
    }

    // 1. Replace custom launcher app name everywhere it matters
    if (wantName) {
      const safeLabel = escapeXmlAttr(String(customAppName).trim());
      manifestXml = manifestXml.replace(
        /(<application\b[^>]*?)\bandroid:label="[^"]*"/,
        `$1android:label="${safeLabel}"`
      );
      if (!/(<application\b[^>]*?)\bandroid:label=/.test(manifestXml)) {
        manifestXml = manifestXml.replace(/<application\b/, `<application android:label="${safeLabel}"`);
      }

      // Also update launcher <activity> / <activity-alias> blocks that explicitly override android:label
      manifestXml = manifestXml.replace(
        /<(activity|activity-alias)\b([\s\S]*?)<\/\1>/g,
        (block, tag, body) => {
          if (!/android\.intent\.category\.LAUNCHER/.test(body)) return block;
          const openEnd = block.indexOf('>');
          if (openEnd < 0) return block;
          let openTag = block.slice(0, openEnd + 1);
          if (/\bandroid:label="[^"]*"/.test(openTag)) {
            openTag = openTag.replace(/\bandroid:label="[^"]*"/, `android:label="${safeLabel}"`);
          }
          return openTag + block.slice(openEnd + 1);
        }
      );
      didChangeName = true;
      console.log(`Applied custom Android launcher label: "${String(customAppName).trim()}"`);
    }

    // 2. Replace custom launcher icon across all mipmap DPIs using a clean adaptive+legacy icon set
    if (wantIcon) {
      const py = ensurePythonPillow();
      const srcImg = path.join(tempRoot, 'icon-src.img');
      const ok = await resolveIconFile(customIconSource, srcImg);
      if (ok && py) {
        const resRoot = path.join(decDir, 'resources');
        const pkgDirs = fs.existsSync(resRoot)
          ? fs.readdirSync(resRoot).filter((d) => fs.statSync(path.join(resRoot, d)).isDirectory())
          : [];
        const targetRes = pkgDirs.length > 0 ? path.join(resRoot, pkgDirs[0], 'res') : path.join(decDir, 'res');

        if (fs.existsSync(targetRes)) {
          const packDir = path.join(tempRoot, 'icon-pack');
          generateAdaptiveIconPack(py, srcImg, packDir);

          // Register new mipmap resources in values/public.xml so APKEditor rebuilds cleanly
          registerMipmapInPublicXml(decDir, ['smedia_custom_launcher', 'smedia_custom_adaptive']);

          // Copy our custom launcher icons (clean new resource names — works on ANY app including adaptive/vector/round!)
          for (const dpi of ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi']) {
            const dstDpi = path.join(targetRes, dpi);
            fs.mkdirSync(dstDpi, { recursive: true });
            fs.copyFileSync(
              path.join(packDir, dpi, 'smedia_custom_launcher.png'),
              path.join(dstDpi, 'smedia_custom_launcher.png')
            );
            fs.copyFileSync(
              path.join(packDir, dpi, 'smedia_custom_adaptive.png'),
              path.join(dstDpi, 'smedia_custom_adaptive.png')
            );
          }

          // Create adaptive icon XML for Android 8.0+ (mipmap-anydpi-v26)
          const anyDpi = path.join(targetRes, 'mipmap-anydpi-v26');
          fs.mkdirSync(anyDpi, { recursive: true });
          const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@mipmap/smedia_custom_adaptive" />
  <foreground android:drawable="@mipmap/smedia_custom_adaptive" />
</adaptive-icon>
`;
          fs.writeFileSync(path.join(anyDpi, 'smedia_custom_launcher.xml'), adaptiveXml, 'utf8');

          // Point <application android:icon / android:roundIcon> and launcher activity/alias icons to @mipmap/smedia_custom_launcher
          manifestXml = manifestXml.replace(
            /(<application\b[^>]*?)\bandroid:icon="[^"]*"/,
            '$1android:icon="@mipmap/smedia_custom_launcher"'
          );
          if (!/(<application\b[^>]*?)\bandroid:icon=/.test(manifestXml)) {
            manifestXml = manifestXml.replace(/<application\b/, '<application android:icon="@mipmap/smedia_custom_launcher"');
          }
          if (/(<application\b[^>]*?)\bandroid:roundIcon="[^"]*"/.test(manifestXml)) {
            manifestXml = manifestXml.replace(
              /(<application\b[^>]*?)\bandroid:roundIcon="[^"]*"/,
              '$1android:roundIcon="@mipmap/smedia_custom_launcher"'
            );
          } else {
            manifestXml = manifestXml.replace(
              /<application\b/,
              '<application android:roundIcon="@mipmap/smedia_custom_launcher"'
            );
          }
          manifestXml = manifestXml.replace(
            /<(activity|activity-alias)\b([\s\S]*?)<\/\1>/g,
            (block, tag, body) => {
              if (!/android\.intent\.category\.LAUNCHER/.test(body)) return block;
              const openEnd = block.indexOf('>');
              if (openEnd < 0) return block;
              let openTag = block.slice(0, openEnd + 1);
              if (/\bandroid:icon="[^"]*"/.test(openTag)) {
                openTag = openTag.replace(/\bandroid:icon="[^"]*"/, 'android:icon="@mipmap/smedia_custom_launcher"');
              }
              if (/\bandroid:roundIcon="[^"]*"/.test(openTag)) {
                openTag = openTag.replace(/\bandroid:roundIcon="[^"]*"/, 'android:roundIcon="@mipmap/smedia_custom_launcher"');
              }
              return openTag + block.slice(openEnd + 1);
            }
          );

          // Also ensure any existing ic_launcher*.png files inside mipmap-* are overwritten cleanly for older launchers
          const allFiles = walkFiles(targetRes);
          for (const f of allFiles) {
            const rel = path.relative(targetRes, f).replace(/\\/g, '/');
            if (/^mipmap-(m|h|xh|xxh|xxxh)dpi\/.*(ic_launcher|launcher_icon).*\.png$/i.test(rel)) {
              const dpiDir = rel.split('/')[0];
              const repl = path.join(packDir, dpiDir, 'smedia_custom_launcher.png');
              if (fs.existsSync(repl)) fs.copyFileSync(repl, f);
            }
          }

          didChangeIcon = true;
          console.log('Applied custom Android launcher icon (@mipmap/smedia_custom_launcher).');
        }
      } else {
        console.warn('Skipping custom icon replacement (Python Pillow missing or icon source unreadable).');
      }
    }

    fs.writeFileSync(manifestPath, manifestXml, 'utf8');

    console.log('Rebuilding APK with APKEditor...');
    try {
      await runCommand(javaBin, [...getJvmTuningArgs(), '-jar', apkEditorJar, 'b', '-f', '-i', decDir, '-o', unsignedApk]);
    } catch (buildErr) {
      if (pkgInfoBackups.length > 0) {
        console.warn('APKEditor build failed with renamed package-info.json; retrying manifest-only rename...');
        for (const bak of pkgInfoBackups) {
          fs.writeFileSync(bak.filePath, bak.original, 'utf8');
        }
        await runCommand(javaBin, [...getJvmTuningArgs(), '-jar', apkEditorJar, 'b', '-f', '-i', decDir, '-o', unsignedApk]);
      } else {
        throw buildErr;
      }
    }
    if (!fs.existsSync(unsignedApk)) {
      throw new Error('APKEditor build did not produce an output APK.');
    }

    // Align APK (4-byte / 16KB page-safe via zipalign)
    let toSignApk = unsignedApk;
    const zipalign = findSdkBuildTool('zipalign');
    if (zipalign) {
      await runCommand(zipalign, ['-f', '-p', '4', unsignedApk, alignedApk]);
      if (fs.existsSync(alignedApk)) toSignApk = alignedApk;
    }

    // Sign with persistent keystore via apksigner v2 + v3 (plus v1 only if legacy minSdk < 24)
    const signing = ensurePersistentKeystore({ keystorePath, keystorePass, keyAlias, keyPass });
    const apksigner = findSdkBuildTool('apksigner');
    if (!apksigner) {
      throw new Error('apksigner not found in ANDROID_HOME/build-tools (needed to re-sign customized APK).');
    }
    fs.mkdirSync(path.dirname(outputApk), { recursive: true });
    const apksignerJar = path.join(path.dirname(apksigner), 'lib', 'apksigner.jar');
    const signArgs = [
      'sign',
      '--ks', signing.keystorePath,
      '--ks-pass', `pass:${signing.keystorePass}`,
      '--ks-key-alias', signing.keyAlias,
      '--key-pass', `pass:${signing.keyPass}`,
      '--v1-signing-enabled', 'false',
      '--v2-signing-enabled', 'true',
      '--v3-signing-enabled', 'true',
      '--out', outputApk,
      toSignApk,
    ];
    if (fs.existsSync(apksignerJar)) {
      await runCommand(javaBin, [...getJvmTuningArgs(), '-jar', apksignerJar, ...signArgs]);
    } else {
      await runCommand(apksigner, signArgs);
    }

    return { modified: didChangeName || didChangeIcon || didClone, didChangeName, didChangeIcon, didClone, outputApk };
  } finally {
    if (!workDir) {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

// Standalone CLI mode: node customize-apk.mjs --in a.apk --out b.apk --name "My App" --icon logo.png
if (process.argv[1] && import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const argv = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) opts[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
  }
  (async () => {
    let jar = opts.apkeditor;
    if (!jar) {
      const rel = await resolveLatestRelease('REAndroid/APKEditor');
      const asset = rel.assets.find((a) => /^APKEditor-.*\.jar$/i.test(a.name));
      jar = path.join(os.tmpdir(), asset.name);
      if (!fs.existsSync(jar)) await downloadFile(asset.url, jar);
    }
    const res = await customizeApkBranding({
      inputApk: path.resolve(opts.in),
      outputApk: path.resolve(opts.out),
      apkEditorJar: path.resolve(jar),
      customAppName: opts.name || '',
      customIconSource: opts.icon || '',
    });
    console.log('CUSTOMIZE_DONE', JSON.stringify(res));
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
