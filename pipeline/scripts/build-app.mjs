import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanRepoSlug, computeSha256, downloadFile, resolveLatestRelease, writeFileAtomic } from './github-utils.mjs';
import { buildMorpheCustomIconDir, customizeApkBranding, ensurePersistentKeystore, findJava, getJvmTuningArgs } from './customize-apk.mjs';
import { isValidAndroidPackage, toSMediaPackageName } from './package-name.mjs';

const SUPPORTED_EXTS = ['apk', 'apkm', 'apks', 'xapk'];

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      opts[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const configJsonPath = opts['config-json'] ? path.resolve(opts['config-json']) : null;
const appIdArg = opts.app;
const variantIdArg = opts.variant;
const outDir = path.resolve(opts['out-dir'] || 'pipeline/out');
const cacheDir = path.resolve(opts['cache-dir'] || 'pipeline/cache');

let matrix;
let app;
let variant;
if (configJsonPath) {
  const customCfg = JSON.parse(fs.readFileSync(configJsonPath, 'utf8'));
  matrix = {
    repository: process.env.GITHUB_REPOSITORY || 'asadandshila/sMedia',
    releaseTag: 'custom-builds',
    stockReleaseTag: 'stock-apks',
    sideBySide: { enabled: customCfg.sideBySide !== false, updatePermissions: true, updateProviders: true },
  };
  app = customCfg;
  variant = (customCfg.variants && customCfg.variants[0]) || {
    id: 'custom',
    label: 'Custom Build',
    patcher: 'universal',
    features: customCfg.features || [],
    stages: customCfg.stages || [],
  };
} else {
  if (!appIdArg || !variantIdArg) {
    console.error('Usage: node pipeline/scripts/build-app.mjs (--app <appId> --variant <variantId> | --config-json <file>) --out-dir <dir>');
    process.exit(1);
  }
  matrix = JSON.parse(fs.readFileSync(path.resolve('pipeline/build-matrix.json'), 'utf8'));
  app = matrix.apps.find((a) => a.id === appIdArg);
  if (!app) {
    console.error(`App not found in build-matrix.json: ${appIdArg}`);
    process.exit(1);
  }
  variant = app.variants.find((v) => v.id === variantIdArg);
  if (!variant) {
    console.error(`Variant not found for ${appIdArg}: ${variantIdArg}`);
    process.exit(1);
  }
}
const appId = app.id || appIdArg || 'custom';
const variantId = variant.id || variantIdArg || 'custom';

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });

function writeMeta(meta) {
  const metaPath = path.join(outDir, `${appId}-${variantId}.meta.json`);
  writeFileAtomic(metaPath, JSON.stringify(meta, null, 2) + '\n');
  console.log(`Wrote metadata: ${metaPath}`);
}

function getFileExt(filePath) {
  return path.extname(filePath).toLowerCase().replace(/^\./, '') || 'apk';
}

function isZipFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size < 100 * 1024) return false;
    const fd = fs.openSync(filePath, 'r');
    const magic = Buffer.alloc(4);
    fs.readSync(fd, magic, 0, 4, 0);
    fs.closeSync(fd);
    return magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04;
  } catch {
    return false;
  }
}

function redactArgsForLog(args) {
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

function runCommand(bin, args, envExtra = {}, timeoutMs = 10 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    console.log(`> ${path.basename(bin)} ${redactArgsForLog(args).join(' ')}`);
    const child = spawn(bin, args, {
      stdio: 'inherit',
      shell: false,
      env: { ...process.env, ...envExtra },
    });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`${path.basename(bin)} timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(bin)} exited with code ${code}`));
    });
  });
}

/**
 * Fast (~2ms) pure-Node ZIP Central Directory reader that detects ABIs inside split
 * bundles (.xapk / .apkm / .apks) BEFORE invoking APKEditor merge.
 */
function probeSplitBundleAbis(bundlePath) {
  let fd;
  try {
    const stat = fs.statSync(bundlePath);
    if (stat.size < 100 * 1024) return [];
    fd = fs.openSync(bundlePath, 'r');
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
    if (cdSize === 0 || cdOffset + cdSize > stat.size) return [];
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    const abis = new Set();
    let pos = 0;
    while (pos + 46 <= cd.length && cd.readUInt32LE(pos) === 0x02014b50) {
      const nameLen = cd.readUInt16LE(pos + 28);
      const extraLen = cd.readUInt16LE(pos + 30);
      const commentLen = cd.readUInt16LE(pos + 32);
      const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').toLowerCase();
      if (/arm64[_-]v8a/.test(name)) abis.add('arm64-v8a');
      if (/armeabi[_-]v7a/.test(name)) abis.add('armeabi-v7a');
      if (/x86[_-]64/.test(name)) abis.add('x86_64');
      else if (/(^|[._/])x86([._/]|$)/.test(name)) abis.add('x86');
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return Array.from(abis);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

function runJavaJar(jarPath, args, envExtra = {}) {
  return runCommand(findJava(), [...getJvmTuningArgs(), '-jar', jarPath, ...args], envExtra);
}

async function ensureEngineJar(engine) {
  const repo = engine === 'revanced' ? 'ReVanced/revanced-cli' : 'MorpheApp/morphe-desktop';
  const rel = await resolveLatestRelease(repo);
  if (!rel) throw new Error(`Could not resolve latest release for ${repo}`);
  const asset = rel.assets.find((a) => a.name.endsWith('-all.jar') || a.name.endsWith('.jar'));
  if (!asset) throw new Error(`No CLI JAR found in ${repo} ${rel.tag}`);
  const dest = path.join(cacheDir, 'engines', asset.name);
  if (!fs.existsSync(dest)) {
    console.log(`Downloading ${repo} ${rel.tag} (${asset.name})...`);
    await downloadFile(asset.url, dest);
  }
  return { jarPath: dest, version: rel.tag };
}

async function ensureApkEditor() {
  const rel = await resolveLatestRelease('REAndroid/APKEditor');
  if (!rel) throw new Error('Could not resolve latest release for REAndroid/APKEditor');
  const asset = rel.assets.find((a) => /^APKEditor-.*\.jar$/i.test(a.name)) || rel.assets.find((a) => a.name.endsWith('.jar'));
  if (!asset) throw new Error(`No APKEditor JAR found in ${rel.tag}`);
  const dest = path.join(cacheDir, 'tools', asset.name);
  if (!fs.existsSync(dest)) {
    console.log(`Downloading REAndroid/APKEditor ${rel.tag} (${asset.name})...`);
    await downloadFile(asset.url, dest);
  }
  return { jarPath: dest, version: rel.tag };
}

async function ensureApkeep() {
  const rel = await resolveLatestRelease('EFForg/apkeep');
  if (!rel) throw new Error('Could not resolve latest release for EFForg/apkeep');
  const isWin = process.platform === 'win32';
  const isArm = process.arch === 'arm64';
  const assetName = isWin
    ? 'apkeep-x86_64-pc-windows-msvc.exe'
    : isArm
      ? 'apkeep-aarch64-unknown-linux-gnu'
      : 'apkeep-x86_64-unknown-linux-gnu';
  const asset = rel.assets.find((a) => a.name === assetName);
  if (!asset) throw new Error(`No apkeep binary (${assetName}) found in EFForg/apkeep ${rel.tag}`);
  const dest = path.join(cacheDir, 'tools', `${rel.tag}-${assetName}`);
  if (!fs.existsSync(dest)) {
    console.log(`Downloading EFForg/apkeep ${rel.tag} (${assetName})...`);
    await downloadFile(asset.url, dest);
    if (!isWin) fs.chmodSync(dest, 0o755);
  }
  return { binPath: dest, version: rel.tag };
}

function findSdkBuildTool(toolBaseName) {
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

function findApkSigner() {
  return findSdkBuildTool('apksigner');
}

/**
 * Invokes apksigner via `java -jar <build-tools>/lib/apksigner.jar` when available.
 * Avoids Windows Node 22+ `spawnSync ...apksigner.bat EINVAL` failures completely.
 */
function execApkSignerSync(apksignerPath, args) {
  const apksignerJar = path.join(path.dirname(apksignerPath), 'lib', 'apksigner.jar');
  if (fs.existsSync(apksignerJar)) {
    return execFileSync(findJava(), ['-jar', apksignerJar, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  return execFileSync(apksignerPath, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function listApkAbis(apkPath) {
  const aapt2 = findSdkBuildTool('aapt2');
  if (aapt2) {
    try {
      const out = execFileSync(aapt2, ['dump', 'badging', apkPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const m = out.match(/native-code:\s*(.+)/);
      if (m) {
        return Array.from(m[1].matchAll(/'([^']+)'/g)).map((x) => x[1]);
      }
      return [];
    } catch {
      // Fallback to unzip below
    }
  }
  try {
    const list = execFileSync('unzip', ['-Z1', apkPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const set = new Set();
    for (const line of list.split(/\r?\n/)) {
      const m = line.match(/^lib\/([^/]+)\//);
      if (m) set.add(m[1]);
    }
    return Array.from(set);
  } catch {
    return [];
  }
}

function inspectBuiltApk(apkPath) {
  const info = {
    packageName: null,
    versionName: null,
    appLabel: null,
    minSdk: null,
    targetSdk: null,
    abis: listApkAbis(apkPath),
    signatureVerified: false,
    v2Signed: false,
    v3Signed: false,
    signerSha256: null,
  };
  const aapt2 = findSdkBuildTool('aapt2');
  if (aapt2) {
    try {
      const out = execFileSync(aapt2, ['dump', 'badging', apkPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const pkgM = out.match(/package:\s+name='([^']+)'[^\n]*versionName='([^']+)'/);
      if (pkgM) {
        info.packageName = pkgM[1];
        info.versionName = pkgM[2];
      }
      const minM = out.match(/minSdkVersion:'(\d+)'|sdkVersion:'(\d+)'/);
      if (minM) info.minSdk = Number(minM[1] || minM[2]);
      const tgtM = out.match(/targetSdkVersion:'(\d+)'/);
      if (tgtM) info.targetSdk = Number(tgtM[1]);
      const lblM = out.match(/application-label:'([^']+)'/);
      if (lblM) info.appLabel = lblM[1];
    } catch (err) {
      console.warn(`aapt2 badging warning: ${err instanceof Error ? err.message : err}`);
    }
  }
  const apksigner = findApkSigner();
  if (apksigner) {
    try {
      // Android 7.0+ (API 24+) accepts APK Signature Scheme v2/v3 without legacy v1 JAR MANIFEST.MF
      const verifyMinSdk = String(Math.max(24, info.minSdk || 24));
      const out = execApkSignerSync(apksigner, ['verify', '--min-sdk-version', verifyMinSdk, '--verbose', '--print-certs', apkPath]);
      info.signatureVerified = true;
      info.v2Signed = /Verified using v2 scheme.*?:\s*true/i.test(out);
      info.v3Signed = /Verified using v3 scheme.*?:\s*true/i.test(out);
      const certM = out.match(/certificate SHA-256 digest:\s*([0-9a-fA-F:]+)/);
      if (certM) info.signerSha256 = certM[1].replace(/[:\s]/g, '').toLowerCase();
    } catch (err) {
      throw new Error(`Built APK failed apksigner verification: ${err instanceof Error ? err.message : err}`);
    }
  }
  return info;
}

/**
 * Verifies APK signing certificate SHA-256 against the official publisher fingerprints
 * declared by the patch bundle's patches-list.json (prevents tampered stock APKs).
 */
function verifyApkSignature(apkPath, allowedSha256List) {
  if (!allowedSha256List || allowedSha256List.length === 0) {
    return { checked: false, ok: true, fingerprint: null };
  }
  const normalizedAllowed = new Set(allowedSha256List.map((s) => String(s).replace(/[:\s]/g, '').toLowerCase()));
  const apksigner = findApkSigner();
  let output = '';

  if (apksigner) {
    try {
      output = execApkSignerSync(apksigner, ['verify', '--print-certs', apkPath]);
      const m = output.match(/certificate SHA-256 digest:\s*([0-9a-fA-F:]+)/);
      if (m) {
        const fp = m[1].replace(/[:\s]/g, '').toLowerCase();
        return { checked: true, ok: normalizedAllowed.has(fp), fingerprint: fp };
      }
    } catch {
      // Fallback to keytool below
    }
  }

  try {
    const keytool = process.env.JAVA_HOME
      ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool')
      : 'keytool';
    output = execFileSync(keytool, ['-printcert', '-jarfile', apkPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const m = output.match(/SHA256:\s*([0-9a-fA-F:]+)/);
    if (m) {
      const fp = m[1].replace(/[:\s]/g, '').toLowerCase();
      return { checked: true, ok: normalizedAllowed.has(fp), fingerprint: fp };
    }
  } catch {
    // Could not inspect v2-only cert without apksigner
  }
  return { checked: false, ok: true, fingerprint: null };
}

/**
 * Fetches compatible target versions and official publisher SHA-256 certificate fingerprints
 * from the active bundle repositories' patches-list.json (supports both Morphe array and map schemas).
 */
async function fetchBundlePatchesMetadata(bundleRefs, targetPkg) {
  const slugs = Array.from(
    new Set(bundleRefs.map((ref) => cleanRepoSlug(ref)).filter((slug) => /^[^/]+\/[^/]+$/.test(slug)))
  );
  const perBundle = await Promise.all(
    slugs.map(async (slug) => {
      let parsed = null;
      for (const branch of ['main', 'master']) {
        try {
          const res = await fetch(`https://raw.githubusercontent.com/${slug}/${branch}/patches-list.json`, {
            headers: { 'User-Agent': 'sMedia-Pipeline/2.9' },
            signal: AbortSignal.timeout(12000),
          });
          if (!res.ok) continue;
          parsed = await res.json();
          break;
        } catch {
          // try next branch
        }
      }
      if (!parsed) return [];
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.patches) ? parsed.patches : [];
      const out = [];
      for (const p of list) {
        if (!p?.name) continue;
        const cp = p.compatiblePackages;
        let matches = false;
        if (!cp) {
          matches = true;
        } else if (Array.isArray(cp)) {
          matches = cp.length === 0 || cp.some((item) => !item?.packageName || item.packageName === targetPkg);
        } else if (typeof cp === 'object') {
          matches = Object.keys(cp).length === 0 || Boolean(cp[targetPkg]);
        }
        if (matches) {
          out.push({
            name: String(p.name),
            isDefault: p.default === true || p.use === true,
            bundle: slug,
          });
        }
      }
      return out;
    })
  );
  return perBundle.flat();
}

async function fetchBundleCompatibility(bundleRefs, targetPkg) {
  const stableVersions = new Set();
  const experimentalVersions = new Set();
  const signatures = new Set();

  for (const ref of bundleRefs) {
    const slug = cleanRepoSlug(ref);
    if (!/^[^/]+\/[^/]+$/.test(slug)) continue;

    let parsed = null;
    for (const branch of ['main', 'master']) {
      try {
        const res = await fetch(`https://raw.githubusercontent.com/${slug}/${branch}/patches-list.json`, {
          headers: { 'User-Agent': 'sMedia-Pipeline/2.5' },
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) continue;
        parsed = await res.json();
        break;
      } catch {
        // try next branch
      }
    }
    if (!parsed) continue;

    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.patches) ? parsed.patches : [];
    for (const p of list) {
      const cp = p?.compatiblePackages;
      if (Array.isArray(cp)) {
        for (const item of cp) {
          if (item?.packageName !== targetPkg) continue;
          for (const sig of item.signatures || []) {
            if (sig) signatures.add(String(sig).toLowerCase());
          }
          for (const t of item.targets || []) {
            if (!t?.version || t.version === 'null') continue;
            if (t.isExperimental) experimentalVersions.add(String(t.version));
            else stableVersions.add(String(t.version));
          }
        }
      } else if (cp && typeof cp === 'object' && Array.isArray(cp[targetPkg])) {
        for (const v of cp[targetPkg]) {
          if (v && v !== 'null') stableVersions.add(String(v));
        }
      }
    }
  }

  return {
    stableVersions: Array.from(stableVersions),
    experimentalVersions: Array.from(experimentalVersions),
    signatures: Array.from(signatures),
  };
}

function compareVersionsDesc(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] || 0) - (pa[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

async function mergeSplitBundleIfNeeded(inputPath, workDir) {
  const ext = getFileExt(inputPath);
  if (ext === 'apk') {
    return { apkPath: inputPath, sourceFormat: 'apk', mergedWithApkEditor: false, apkEditorVersion: null };
  }
  if (!['apkm', 'apks', 'xapk'].includes(ext)) {
    return { apkPath: inputPath, sourceFormat: ext, mergedWithApkEditor: false, apkEditorVersion: null };
  }

  console.log(`Detected split bundle (.${ext}). Merging into universal APK via APKEditor...`);
  const editor = await ensureApkEditor();
  const mergedPath = path.join(workDir, `${app.packageName}-merged.apk`);
  fs.mkdirSync(workDir, { recursive: true });
  await runJavaJar(editor.jarPath, ['m', '-i', inputPath, '-o', mergedPath]);
  if (!fs.existsSync(mergedPath)) {
    throw new Error(`APKEditor finished without producing ${mergedPath}`);
  }
  console.log(`Merged .${ext} -> ${path.basename(mergedPath)}`);
  return {
    apkPath: mergedPath,
    sourceFormat: ext,
    mergedWithApkEditor: true,
    apkEditorVersion: editor.version,
  };
}

async function ensureBundle(bundleRef, engine) {
  if (fs.existsSync(bundleRef)) return { path: bundleRef, version: 'local' };
  const slug = cleanRepoSlug(bundleRef);
  if (/^[^/]+\/[^/]+$/.test(slug)) {
    const ext = engine === 'revanced' ? '.rvp' : '.mpp';
    const rel = await resolveLatestRelease(slug);
    if (rel) {
      const asset = rel.assets.find((a) => a.name.endsWith(ext) || a.name.endsWith('.mpp') || a.name.endsWith('.rvp'));
      if (asset) {
        const dest = path.join(cacheDir, 'bundles', `${slug.replace('/', '_')}-${rel.tag}-${asset.name}`);
        if (!fs.existsSync(dest)) {
          console.log(`Downloading bundle ${slug} ${rel.tag} (${asset.name})...`);
          await downloadFile(asset.url, dest);
        }
        return { path: dest, version: rel.tag };
      }
    }
    throw new Error(`Could not resolve downloadable patch bundle release for ${slug}`);
  }
  return { path: bundleRef, version: 'remote' };
}

async function fetchPureApkVariantUrls(pkg, ver) {
  try {
    const res = await fetch(
      `https://api.pureapk.com/m/v3/cms/app_version?hl=en-US&package_name=${encodeURIComponent(pkg)}`,
      {
        headers: { 'x-cv': '3172501', 'x-sv': '29', 'x-abis': 'arm64-v8a', 'x-gp': '1' },
        signal: AbortSignal.timeout(20000),
      }
    );
    if (!res.ok) return [];
    const str = Buffer.from(await res.arrayBuffer()).toString('latin1');
    const urlRe = /(X?APKJ)..(https?:\/\/[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b[-a-zA-Z0-9()@:%_+.~#?&//=]*)/g;
    const found = [];
    const seen = new Set();

    if (ver) {
      const esc = ver.replace(/\./g, '\\.');
      const blockRe = new RegExp(`[^0-9]${esc}:([\\s\\S]{0,6000}?)(?=(?:[^0-9]\\d+\\.\\d+)|$)`, 'g');
      let bm;
      while ((bm = blockRe.exec(str)) !== null) {
        let um;
        while ((um = urlRe.exec(bm[1])) !== null) {
          if (seen.has(um[2])) continue;
          seen.add(um[2]);
          found.push({ ext: um[1] === 'XAPKJ' ? 'xapk' : 'apk', url: um[2] });
        }
      }
    } else {
      let um;
      while ((um = urlRe.exec(str)) !== null && found.length < 6) {
        if (seen.has(um[2])) continue;
        seen.add(um[2]);
        found.push({ ext: um[1] === 'XAPKJ' ? 'xapk' : 'apk', url: um[2] });
      }
    }
    return found;
  } catch {
    return [];
  }
}

async function validateAndStoreStock(picked, ext, ver, compat, workDir, providerLabel) {
  if (!isZipFile(picked)) {
    console.log(`Downloaded ${path.basename(picked)} failed ZIP validation, skipping.`);
    return null;
  }
  const mergeWorkDir = path.join(workDir, 'apkeep-merge');
  fs.rmSync(mergeWorkDir, { recursive: true, force: true });
  let mergedInfo;
  try {
    mergedInfo = await mergeSplitBundleIfNeeded(picked, mergeWorkDir);
  } catch (err) {
    console.warn(`APKEditor merge failed for ${app.packageName}@${ver || 'latest'}: ${err instanceof Error ? err.message : err}.`);
    return null;
  }

  const mergedStat = fs.statSync(mergedInfo.apkPath);
  if (mergedStat.size < 1.5 * 1024 * 1024) {
    console.warn(`Rejecting suspiciously small stock APK (${Math.round(mergedStat.size / 1024)} KB) for ${app.packageName}@${ver || 'latest'} — likely a stub.`);
    return null;
  }
  const aapt2Check = findSdkBuildTool('aapt2');
  if (aapt2Check) {
    try {
      const badging = execFileSync(aapt2Check, ['dump', 'badging', mergedInfo.apkPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (/versionName='[^']*CrOS[^']*'/i.test(badging)) {
        console.warn(`Rejecting ChromeOS stub APK for ${app.packageName}@${ver || 'latest'}.`);
        return null;
      }
    } catch {
      // ignore badging warning here
    }
  }

  const sigCheck = verifyApkSignature(mergedInfo.apkPath, compat.signatures);
  if (sigCheck.checked && !sigCheck.ok) {
    console.warn(
      `SECURITY: Rejecting ${app.packageName}@${ver || 'latest'} — certificate SHA-256 ${sigCheck.fingerprint} does not match official publisher fingerprints!`
    );
    return null;
  }
  if (sigCheck.checked && sigCheck.ok) {
    console.log(`Verified official publisher certificate SHA-256: ${sigCheck.fingerprint}`);
  }

  const abis = listApkAbis(mergedInfo.apkPath);
  console.log(`Stock ABIs for ${app.packageName}@${ver || 'latest'} (${providerLabel}): ${abis.join(', ') || 'universal/none'}`);

  const stableCopy = path.join(cacheDir, 'stock', `${app.packageName}-${ver || 'latest'}.apk`);
  fs.mkdirSync(path.dirname(stableCopy), { recursive: true });
  fs.copyFileSync(mergedInfo.apkPath, stableCopy);

  return {
    path: stableCopy,
    version: ver || 'latest',
    format: 'apk',
    sourceFormat: ext,
    abis,
    mergedWithApkEditor: mergedInfo.mergedWithApkEditor,
    apkEditorVersion: mergedInfo.apkEditorVersion,
    stockProvider: `${providerLabel}${sigCheck.checked ? '-sig-verified' : ''}`,
    usedForceFallback: ver === null,
  };
}

async function autoFetchViaApkeep(compat, workDir) {
  const apkeep = await ensureApkeep();
  const dlDir = path.join(workDir, 'apkeep-dl');
  const candidates = [];

  if (app.recommendedVersion && app.recommendedVersion !== 'latest') {
    candidates.push(app.recommendedVersion);
  }
  for (const v of [...compat.stableVersions].sort(compareVersionsDesc)) {
    if (!candidates.includes(v)) candidates.push(v);
  }
  for (const v of [...compat.experimentalVersions].sort(compareVersionsDesc).slice(0, 3)) {
    if (!candidates.includes(v)) candidates.push(v);
  }
  candidates.push(null);

  let fallbackCandidate = null;
  for (const ver of candidates) {
    fs.rmSync(dlDir, { recursive: true, force: true });
    fs.mkdirSync(dlDir, { recursive: true });
    const appSpec = ver ? `${app.packageName}@${ver}` : app.packageName;
    console.log(`Trying EFForg/apkeep (${apkeep.version}) for ${appSpec} [arm64-v8a]...`);
    try {
      await runCommand(
        apkeep.binPath,
        ['-a', appSpec, '-d', 'apk-pure', '-o', 'acknowledge_dangers=true,arch=arm64-v8a', dlDir],
        {},
        180000
      );
    } catch (err) {
      console.log(`apkeep attempt failed for ${appSpec}: ${err instanceof Error ? err.message : err}`);
    }

    const files = fs
      .readdirSync(dlDir)
      .filter((f) => SUPPORTED_EXTS.includes(getFileExt(f)))
      .map((f) => path.join(dlDir, f));

    if (files.length > 0) {
      const picked = files[0];
      const resultObj = await validateAndStoreStock(picked, getFileExt(picked), ver, compat, workDir, 'apkeep-apkpure');
      if (resultObj) {
        if (resultObj.abis.length === 0 || resultObj.abis.includes('arm64-v8a')) {
          return resultObj;
        }
        console.warn(`Got ${resultObj.abis.join(', ')} for ${appSpec}; checking alternate ABI variants on PureAPK API...`);
        if (!fallbackCandidate) fallbackCandidate = resultObj;
      }
    }

    // Check alternate XAPK/APK variants for this same version (e.g., arm64-v8a sits after armeabi-v7a)
    const altUrls = await fetchPureApkVariantUrls(app.packageName, ver);
    for (let idx = 0; idx < Math.min(altUrls.length, 5); idx++) {
      const alt = altUrls[idx];
      const altDest = path.join(dlDir, `alt-${idx}.${alt.ext}`);
      try {
        console.log(`Trying PureAPK variant #${idx + 1} (.${alt.ext}) for ${appSpec}...`);
        await downloadFile(alt.url, altDest, 1);
        if (alt.ext !== 'apk') {
          const probedAbis = probeSplitBundleAbis(altDest);
          if (probedAbis.length > 0 && !probedAbis.includes('arm64-v8a')) {
            console.log(`Skipping variant #${idx + 1} (${probedAbis.join(',')}, no arm64-v8a) before merge.`);
            continue;
          }
        }
        const resultObj = await validateAndStoreStock(altDest, alt.ext, ver, compat, workDir, 'pureapk-arm64');
        if (!resultObj) continue;
        if (resultObj.abis.length === 0 || resultObj.abis.includes('arm64-v8a')) {
          return resultObj;
        }
        if (!fallbackCandidate) fallbackCandidate = resultObj;
      } catch (err) {
        console.log(`Variant #${idx + 1} skipped: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  return fallbackCandidate;
}

async function acquireStockApk(compat, workDir) {
  // 1. Explicit env override
  if (process.env.STOCK_APK_PATH && fs.existsSync(process.env.STOCK_APK_PATH)) {
    const resolved = path.resolve(process.env.STOCK_APK_PATH);
    return { path: resolved, version: app.recommendedVersion || 'custom', format: getFileExt(resolved), stockProvider: 'local-env' };
  }

  // 2. Direct user-supplied URL (stockSource.directUrl or stockSource.url)
  const directUrl = app.stockSource?.directUrl || app.stockSource?.url;
  if (directUrl && /^https?:\/\//i.test(directUrl)) {
    const urlPathExt = getFileExt(new URL(directUrl).pathname);
    const ext = SUPPORTED_EXTS.includes(urlPathExt) ? urlPathExt : 'apk';
    const dest = path.join(cacheDir, 'stock', `${app.packageName}.${ext}`);
    try {
      console.log(`Fetching direct stock bundle URL: ${directUrl}`);
      await downloadFile(directUrl, dest, 1);
      if (isZipFile(dest)) {
        return { path: dest, version: app.recommendedVersion || 'latest', format: ext, stockProvider: 'direct-url' };
      }
      console.log('Direct URL returned non-ZIP content (possibly HTML gate). Ignoring cleanly.');
      fs.unlinkSync(dest);
    } catch (err) {
      console.log(`Direct URL fetch skipped: ${err instanceof Error ? err.message : err}`);
    }
  }

  // 3. Stock APKs GitHub Release vault — user uploads always take priority!
  if (app.stockSource?.type === 'stock-release-tag' || app.stockSource?.assetName) {
    const repo = process.env.GITHUB_REPOSITORY || matrix.repository;
    const tag = matrix.stockReleaseTag || 'stock-apks';
    if (repo && !repo.includes('YOUR_GITHUB_USERNAME')) {
      const candidates = [];
      if (app.stockSource?.assetName) candidates.push(app.stockSource.assetName);
      for (const ext of SUPPORTED_EXTS) {
        const name = `${app.packageName}.${ext}`;
        if (!candidates.includes(name)) candidates.push(name);
      }
      for (const assetName of candidates) {
        const url = `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(assetName)}`;
        const dest = path.join(cacheDir, 'stock', assetName);
        try {
          console.log(`Checking stock release asset: ${assetName}`);
          await downloadFile(url, dest, 0);
          if (isZipFile(dest)) {
            return { path: dest, version: app.recommendedVersion || 'latest', format: getFileExt(assetName), stockProvider: 'stock-apks-vault' };
          }
          fs.unlinkSync(dest);
        } catch {
          // Try next extension
        }
      }
    }
  }

  // 3b. Reuse verified local stock APK cache (skips re-downloading & APKEditor merging on rebuilds)
  if (process.env.FORCE_STOCK_REFRESH !== 'true') {
    const stockDir = path.join(cacheDir, 'stock');
    if (fs.existsSync(stockDir)) {
      const verCandidates = [];
      if (app.recommendedVersion && app.recommendedVersion !== 'latest') {
        verCandidates.push(app.recommendedVersion);
      }
      for (const v of [...compat.stableVersions].sort(compareVersionsDesc)) {
        if (!verCandidates.includes(v)) verCandidates.push(v);
      }
      verCandidates.push('latest');

      for (const ver of verCandidates) {
        const cand = path.join(stockDir, `${app.packageName}-${ver}.apk`);
        if (!fs.existsSync(cand) || !isZipFile(cand)) continue;
        const st = fs.statSync(cand);
        if (st.size < 1.5 * 1024 * 1024) continue;
        const abis = listApkAbis(cand);
        if (abis.length > 0 && !abis.includes('arm64-v8a')) continue;
        const sigCheck = verifyApkSignature(cand, compat.signatures);
        if (sigCheck.checked && !sigCheck.ok) continue;
        console.log(`Reusing cached stock APK: ${path.basename(cand)} (${abis.join(', ') || 'universal'} verified)`);
        return {
          path: cand,
          version: ver,
          format: 'apk',
          sourceFormat: 'apk',
          abis,
          mergedWithApkEditor: false,
          stockProvider: `local-stock-cache${sigCheck.checked ? '-sig-verified' : ''}`,
          usedForceFallback: ver === 'latest',
        };
      }
    }
  }

  // 4. Automated stock APK fetch via EFForg/apkeep (no anti-bot bypass, SHA-256 cert verified)
  if (app.stockSource?.autoFetch !== false && process.env.DISABLE_AUTO_STOCK !== 'true') {
    const fetched = await autoFetchViaApkeep(compat, workDir);
    if (fetched) return fetched;
  }

  return null;
}

async function main() {
  const startedAt = new Date().toISOString();

  // Case A: Companion APKs (directly sourced from authentic GitHub Releases)
  if (app.stockSource?.type === 'github-release') {
    const rel = await resolveLatestRelease(app.stockSource.repo);
    if (!rel) throw new Error(`Could not resolve release for ${app.stockSource.repo}`);
    const re = app.stockSource.assetPattern ? new RegExp(app.stockSource.assetPattern, 'i') : /\.apk$/i;
    const asset = rel.assets.find((a) => re.test(a.name)) || rel.assets.find((a) => a.name.endsWith('.apk'));
    if (!asset) throw new Error(`No matching APK asset found in ${app.stockSource.repo} ${rel.tag}`);

    const fileName = `sMedia-${app.id}-${variant.id}-${rel.tag.replace(/[^a-zA-Z0-9._-]/g, '_')}.apk`;
    const dest = path.join(outDir, fileName);
    console.log(`Downloading companion ${app.name} ${rel.tag} (${asset.name})...`);
    const { size } = await downloadFile(asset.url, dest);
    const sha256 = await computeSha256(dest);

    writeMeta({
      appId: app.id,
      packageName: app.packageName,
      appName: app.name,
      category: app.category,
      variantId: variant.id,
      variantLabel: variant.label,
      patcher: variant.patcher,
      status: 'ready',
      version: rel.tag,
      patcherVersion: rel.tag,
      sourceFormat: 'apk',
      mergedWithApkEditor: false,
      bundles: [app.stockSource.repo],
      fileName,
      fileSize: size,
      sha256,
      builtAt: new Date().toISOString(),
      startedAt,
      upstreamReleaseUrl: rel.releaseUrl,
    });
    return;
  }

  const stages = variant.stages || [];
  if (stages.length === 0) {
    throw new Error(`No patch stages defined for ${app.id}/${variant.id}`);
  }

  const tempRoot = path.join(cacheDir, 'work', `${appId}-${variantId}`);
  fs.rmSync(tempRoot, { recursive: true, force: true });
  fs.mkdirSync(tempRoot, { recursive: true });

  const allBundleRefs = stages.flatMap((s) => s.bundles || []);
  const compat = await fetchBundleCompatibility(allBundleRefs, app.packageName);
  console.log(
    `Bundle compat for ${app.packageName}: stable=${compat.stableVersions.slice(0, 4).join(',') || 'none'} exp=${compat.experimentalVersions.slice(0, 2).join(',') || 'none'} sigs=${compat.signatures.length}`
  );

  // Case B: Patchable app (.apk, .apkm, .apks, .xapk)
  const stock = await acquireStockApk(compat, tempRoot);
  if (!stock) {
    console.log(`Marking ${app.name} (${variant.id}) as awaiting-stock-apk.`);
    writeMeta({
      appId: app.id,
      packageName: app.packageName,
      appName: app.name,
      category: app.category,
      variantId: variant.id,
      variantLabel: variant.label,
      patcher: variant.patcher,
      status: 'awaiting-stock-apk',
      version: app.recommendedVersion || 'unknown',
      patcherVersion: null,
      sourceFormat: null,
      mergedWithApkEditor: false,
      bundles: allBundleRefs,
      fileName: null,
      fileSize: 0,
      sha256: null,
      builtAt: new Date().toISOString(),
      note: `Auto-fetch via apkeep did not return a verified stock APK. Upload authentic ${app.packageName}.{apk,apkm,apks,xapk} to "${matrix.stockReleaseTag || 'stock-apks'}".`,
    });
    return;
  }

  // Merge split bundle (.apkm / .apks / .xapk) if not already merged by apkeep step
  const merged =
    stock.mergedWithApkEditor !== undefined
      ? {
          apkPath: stock.path,
          sourceFormat: stock.sourceFormat || stock.format,
          mergedWithApkEditor: Boolean(stock.mergedWithApkEditor),
          apkEditorVersion: stock.apkEditorVersion || null,
        }
      : await mergeSplitBundleIfNeeded(stock.path, tempRoot);

  // Side-by-side package renaming: smedia.<appname>.com
  const sideBySideEnabled =
    variant.sideBySide !== undefined
      ? Boolean(variant.sideBySide)
      : app.sideBySide !== undefined
        ? Boolean(app.sideBySide)
        : matrix.sideBySide?.enabled !== false;

  const rawTargetPkg =
    opts['package-name'] ||
    variant.patchedPackageName ||
    app.patchedPackageName ||
    toSMediaPackageName(app.id || app.name);

  const targetPackageName =
    sideBySideEnabled && isValidAndroidPackage(rawTargetPkg) && rawTargetPkg !== app.packageName
      ? rawTargetPkg
      : app.packageName;

  if (sideBySideEnabled && targetPackageName !== app.packageName) {
    console.log(`Side-by-side mode enabled: ${app.packageName} -> ${targetPackageName}`);
  }

  // Always sign with a persistent keystore (CI secret keystore, or persistent ~/.smedia/smedia-signing.jks)
  const signing = ensurePersistentKeystore({
    keystorePath: process.env.SMEDIA_KEYSTORE_PATH || null,
    keystorePass: process.env.SMEDIA_KEYSTORE_PASS || '',
    keyAlias: process.env.SMEDIA_KEY_ALIAS || '',
    keyPass: process.env.SMEDIA_KEY_PASS || '',
  });
  const keystorePath = signing.keystorePath;
  const keystorePass = signing.keystorePass;
  const keyAlias = signing.keyAlias;
  const keyPass = signing.keyPass;

  let currentInput = merged.apkPath;
  const usedBundles = [];
  const usedVersions = [];
  if (merged.mergedWithApkEditor && merged.apkEditorVersion) {
    usedVersions.push(`apkeditor:${merged.apkEditorVersion}`);
  }
  if (stock.stockProvider) {
    usedVersions.push(`stock:${stock.stockProvider}`);
  }

  for (let i = 0; i < stages.length; i++) {
    const stage = stages[i];
    const isFinal = i === stages.length - 1;

    const stageOut = isFinal
      ? path.join(outDir, `sMedia-${app.id}-${variant.id}-${(stock.version || 'latest').replace(/[^a-zA-Z0-9._-]/g, '_')}.apk`)
      : path.join(tempRoot, `stage-${i}.apk`);

    const args = ['patch'];
    const stageBundles = [...(stage.bundles || [])];
    const customClonePatch = stage.clonePatch || null;
    const autoAddedMorphe =
      isFinal &&
      sideBySideEnabled &&
      targetPackageName !== app.packageName &&
      stage.engine === 'morphe' &&
      !customClonePatch &&
      !stageBundles.some((b) => String(b).toLowerCase().includes('morpheapp/morphe-patches'));

    if (autoAddedMorphe) {
      stageBundles.push('MorpheApp/morphe-patches');
    }

    // Download/resolve patcher engine JAR and all patch bundles in parallel
    const [{ jarPath, version }, bundleResults] = await Promise.all([
      ensureEngineJar(stage.engine),
      Promise.all(stageBundles.map((b) => ensureBundle(b, stage.engine))),
    ]);
    usedVersions.push(`${stage.engine}:${version}`);

    const resolvedBundles = stageBundles.map((b, idx) => {
      const resolved = bundleResults[idx];
      usedBundles.push(`${cleanRepoSlug(b)}@${resolved.version}`);
      return {
        ref: b,
        slug: cleanRepoSlug(b),
        path: resolved.path,
        version: resolved.version,
        autoAdded: autoAddedMorphe && cleanRepoSlug(b).toLowerCase() === 'morpheapp/morphe-patches',
      };
    });

    const hasPrefixFilter = Array.isArray(stage.includePatchPrefixes) && stage.includePatchPrefixes.length > 0;
    const customAppName = String(opts['custom-name'] || variant.customAppName || app.customAppName || '').trim();
    const customIconSrc = String(opts['custom-icon'] || variant.customIconUrl || app.customIconUrl || '').trim();
    const morpheDataDir = path.join(cacheDir, 'morphe-data');

    if (stage.engine === 'morphe') {
      // Use Morphe CLI's native options-create + --options-file so multi-bundle patch selection
      // and per-patch options apply reliably across ALL bundles (avoids picocli -p group bug).
      const optionsFilePath = path.join(tempRoot, `stage-${i}-options.json`);
      const bundleArgs = resolvedBundles.flatMap((b) => ['-p', b.path]);

      await runJavaJar(
        jarPath,
        ['options-create', '-f', app.packageName, '-o', optionsFilePath, ...bundleArgs],
        { MORPHE_DATA_DIR: morpheDataDir }
      );
      let optionsData = JSON.parse(fs.readFileSync(optionsFilePath, 'utf8'));

      const includeSet = new Set(stage.includePatches || []);
      const excludeSet = new Set(stage.excludePatches || []);
      if (includeSet.size > 0) {
        const presentNames = new Set();
        for (const bundleObj of optionsData) {
          for (const patchName of Object.keys(bundleObj?.patches || {})) presentNames.add(patchName);
        }
        const missing = [...includeSet].filter((name) => !presentNames.has(name));
        if (missing.length > 0) {
          console.log(`Re-running options-create without package filter for forced patch(es): ${missing.join(', ')}`);
          await runJavaJar(
            jarPath,
            ['options-create', '-o', optionsFilePath, ...bundleArgs],
            { MORPHE_DATA_DIR: morpheDataDir }
          );
          optionsData = JSON.parse(fs.readFileSync(optionsFilePath, 'utf8'));
        }
      }

      const autoAddedSources = new Set(
        resolvedBundles.filter((b) => b.autoAdded).map((b) => path.basename(b.path).toLowerCase())
      );

      for (const bundleObj of optionsData) {
        const srcLower = String(bundleObj?.meta?.source || '').toLowerCase();
        const isAutoAddedBundle =
          autoAddedMorphe &&
          (autoAddedSources.has(srcLower) || srcLower.includes('morpheapp_morphe-patches'));

        for (const [patchName, patchCfg] of Object.entries(bundleObj?.patches || {})) {
          const wasDefault = Boolean(patchCfg.enabled);
          if (isAutoAddedBundle) {
            patchCfg.enabled = false;
          } else if (hasPrefixFilter) {
            patchCfg.enabled =
              wasDefault &&
              !excludeSet.has(patchName) &&
              stage.includePatchPrefixes.some((pref) => patchName.startsWith(pref));
          } else if (stage.exclusive) {
            patchCfg.enabled = includeSet.has(patchName);
          } else {
            if (includeSet.has(patchName)) patchCfg.enabled = true;
            if (excludeSet.has(patchName)) patchCfg.enabled = false;
          }
        }
      }

      // Apply stage.options with type coercion to matching enabled patches
      for (const [optKey, optVal] of Object.entries(stage.options || {})) {
        for (const bundleObj of optionsData) {
          for (const patchCfg of Object.values(bundleObj?.patches || {})) {
            if (!patchCfg.enabled || !patchCfg.options) continue;
            if (!Object.prototype.hasOwnProperty.call(patchCfg.options, optKey)) continue;
            const cur = patchCfg.options[optKey];
            if (typeof cur === 'boolean') patchCfg.options[optKey] = String(optVal) === 'true';
            else if (typeof cur === 'number') patchCfg.options[optKey] = Number(optVal);
            else patchCfg.options[optKey] = String(optVal);
          }
        }
      }

      // Native Morphe branding for YouTube / YouTube Music
      if (
        isFinal &&
        (customAppName || customIconSrc) &&
        (app.packageName === 'com.google.android.youtube' || app.packageName === 'com.google.android.apps.youtube.music')
      ) {
        const iconPackDir = customIconSrc ? await buildMorpheCustomIconDir(customIconSrc, tempRoot) : null;
        if (customAppName || iconPackDir) {
          for (const bundleObj of optionsData) {
            const cb = bundleObj?.patches?.['Custom branding'];
            if (!cb) continue;
            cb.enabled = true;
            cb.options = cb.options || {};
            if (customAppName) cb.options.customName = customAppName;
            if (iconPackDir) {
              cb.options.customIcon = iconPackDir;
              cb.options.appIcon = 'custom';
            }
            break;
          }
        }
      }

      // Side-by-side package rename on final stage
      if (isFinal && sideBySideEnabled && targetPackageName !== app.packageName) {
        const cloneName = customClonePatch || 'Clone app';
        for (const bundleObj of optionsData) {
          const cp = bundleObj?.patches?.[cloneName];
          if (!cp) continue;
          cp.enabled = true;
          cp.options = cp.options || {};
          cp.options.packageName = targetPackageName;
          if (customClonePatch) {
            for (const [k, v] of Object.entries(stage.cloneOptions || {})) {
              const cur = cp.options[k];
              if (typeof cur === 'boolean') cp.options[k] = String(v) === 'true';
              else if (typeof cur === 'number') cp.options[k] = Number(v);
              else cp.options[k] = String(v);
            }
            if (customAppName && (customClonePatch === 'NewX: Clone' || customClonePatch === 'Clone')) {
              cp.options.appName = customAppName;
            } else if (customAppName && customClonePatch.startsWith('Clone install under')) {
              cp.options.cloneAppName = customAppName;
            }
          } else {
            cp.options.updatePermissions = matrix.sideBySide?.updatePermissions !== false;
            cp.options.updateProviders = matrix.sideBySide?.updateProviders !== false;
          }
          break;
        }
      }

      fs.writeFileSync(optionsFilePath, JSON.stringify(optionsData, null, 2), 'utf8');

      const enabledList = [];
      for (const bundleObj of optionsData) {
        for (const [patchName, patchCfg] of Object.entries(bundleObj?.patches || {})) {
          if (patchCfg.enabled) enabledList.push(patchName);
        }
      }
      console.log(`Morphe options-file enabled (${enabledList.length}): ${enabledList.join(', ')}`);

      args.push(...bundleArgs, '--options-file', optionsFilePath, '-o', stageOut);
      if (stage.prerelease) args.push('--prerelease');
      if (stage.force || stock.usedForceFallback) args.push('--force');
      if (stage.continueOnError !== false) args.push('--continue-on-error');
      const stockHasArm64 = !Array.isArray(stock.abis) || stock.abis.length === 0 || stock.abis.includes('arm64-v8a');
      if (stage.stripLibs && stockHasArm64) args.push('--striplibs', stage.stripLibs);
    } else {
      for (const b of resolvedBundles) args.push('-p', b.path);
      args.push('-o', stageOut);
      if (stage.exclusive || hasPrefixFilter) args.push('--exclusive');
      if (stage.force || stock.usedForceFallback) args.push('--force');

      if (hasPrefixFilter) {
        const excludes = new Set(stage.excludePatches || []);
        const bundlePatches = await fetchBundlePatchesMetadata(stage.bundles || [], app.packageName);
        const matched = bundlePatches.filter(
          (p) =>
            p.isDefault &&
            !excludes.has(p.name) &&
            stage.includePatchPrefixes.some((pref) => p.name.startsWith(pref))
        );
        console.log(
          `Prefix filter [${stage.includePatchPrefixes.join(', ')}] selected ${matched.length} default patch(es) for ${app.packageName}`
        );
        for (const p of matched) {
          args.push('-e', p.name);
        }
      }

      for (const p of stage.includePatches || []) args.push('-e', p);
      for (const p of stage.excludePatches || []) args.push('-d', p);
      for (const [k, v] of Object.entries(stage.options || {})) args.push(`-O${k}=${v}`);

      if (isFinal && sideBySideEnabled && targetPackageName !== app.packageName) {
        args.push('-e', 'Change package name', `-OpackageName=${targetPackageName}`);
      }
    }

    if (!isFinal) {
      args.push('--unsigned');
    } else if (keystorePath) {
      args.push('--keystore', keystorePath);
      if (keystorePass) args.push('--keystore-password', keystorePass);
      if (keyAlias) args.push('--keystore-entry-alias', keyAlias);
      if (keyPass) args.push('--keystore-entry-password', keyPass);
    }

    args.push('-t', path.join(tempRoot, `tmp-${i}`));
    args.push(currentInput);

    await runJavaJar(jarPath, args, { MORPHE_DATA_DIR: morpheDataDir });
    currentInput = stageOut;
  }

  if (!fs.existsSync(currentInput)) {
    throw new Error(`Patcher finished without producing ${currentInput}`);
  }

  // Check whether Morphe actually renamed the package; if not, apply universal APKEditor cloning
  const preCheck = inspectBuiltApk(currentInput);
  const needFallbackClone =
    sideBySideEnabled &&
    targetPackageName !== app.packageName &&
    (!preCheck.packageName || preCheck.packageName === app.packageName);

  if (needFallbackClone) {
    console.log(
      `Morphe kept original package (${preCheck.packageName || app.packageName}); applying universal APKEditor side-by-side clone -> ${targetPackageName}...`
    );
  }

  // Universal post-patch cloning and/or branding (works on ALL 2,569+ apps!)
  const wantCustomName = String(opts['custom-name'] || variant.customAppName || app.customAppName || '').trim();
  const wantCustomIcon = String(opts['custom-icon'] || variant.customIconUrl || app.customIconUrl || '').trim();
  if (wantCustomName || wantCustomIcon || needFallbackClone) {
    try {
      const editor = await ensureApkEditor();
      const brandedOut = path.join(tempRoot, 'branded-final.apk');
      const brandRes = await customizeApkBranding({
        inputApk: currentInput,
        outputApk: brandedOut,
        apkEditorJar: editor.jarPath,
        customAppName: wantCustomName,
        customIconSource: wantCustomIcon,
        originalPackageName: needFallbackClone ? app.packageName : '',
        targetPackageName: needFallbackClone ? targetPackageName : '',
        keystorePath,
        keystorePass,
        keyAlias,
        keyPass,
        workDir: path.join(tempRoot, 'brand'),
      });
      if (brandRes.modified && fs.existsSync(brandedOut)) {
        fs.copyFileSync(brandedOut, currentInput);
        if (brandRes.didClone) usedVersions.push('smedia-clone:1');
        if (brandRes.didChangeName || brandRes.didChangeIcon) usedVersions.push('smedia-branding:1');
      }
    } catch (err) {
      if (needFallbackClone) {
        console.warn(`WARNING: Universal side-by-side clone failed for ${app.packageName} -> ${targetPackageName}: ${err instanceof Error ? err.message : err}`);
      } else {
        console.warn(`Universal branding step warning: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  const stat = fs.statSync(currentInput);
  const sha256 = await computeSha256(currentInput);
  const builtInfo = inspectBuiltApk(currentInput);
  const finalPackageName = builtInfo.packageName || targetPackageName;
  const finalVersion = builtInfo.versionName || stock.version;
  const isActuallySideBySide = finalPackageName !== app.packageName;
  console.log(
    `Built APK verified: pkg=${finalPackageName} ver=${finalVersion} label=${builtInfo.appLabel || app.name} abis=[${builtInfo.abis.join(',')}] minSdk=${builtInfo.minSdk} targetSdk=${builtInfo.targetSdk} sigVerified=${builtInfo.signatureVerified} v2=${builtInfo.v2Signed} v3=${builtInfo.v3Signed} signer=${builtInfo.signerSha256 ? builtInfo.signerSha256.slice(0, 12) : 'none'}`
  );

  writeMeta({
    appId: app.id,
    packageName: app.packageName,
    originalPackageName: app.packageName,
    patchedPackageName: finalPackageName,
    sideBySide: isActuallySideBySide,
    appName: app.name,
    appLabel: builtInfo.appLabel || app.name,
    category: app.category,
    variantId: variant.id,
    variantLabel: variant.label,
    patcher: variant.patcher,
    status: 'ready',
    version: finalVersion,
    patcherVersion: usedVersions.join(', '),
    sourceFormat: merged.sourceFormat,
    mergedWithApkEditor: merged.mergedWithApkEditor,
    abis: builtInfo.abis,
    minSdk: builtInfo.minSdk,
    targetSdk: builtInfo.targetSdk,
    signatureVerified: builtInfo.signatureVerified,
    v2Signed: builtInfo.v2Signed,
    v3Signed: builtInfo.v3Signed,
    signerSha256: builtInfo.signerSha256,
    bundles: usedBundles,
    fileName: path.basename(currentInput),
    fileSize: stat.size,
    sha256,
    builtAt: new Date().toISOString(),
    startedAt,
  });
}

main().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
