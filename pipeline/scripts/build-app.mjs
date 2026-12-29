import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanRepoSlug, computeSha256, downloadFile, resolveLatestRelease } from './github-utils.mjs';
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
const appId = opts.app;
const variantId = opts.variant;
const outDir = path.resolve(opts['out-dir'] || 'pipeline/out');
const cacheDir = path.resolve(opts['cache-dir'] || 'pipeline/cache');

if (!appId || !variantId) {
  console.error('Usage: node pipeline/scripts/build-app.mjs --app <appId> --variant <variantId> --out-dir <dir>');
  process.exit(1);
}

const matrix = JSON.parse(fs.readFileSync(path.resolve('pipeline/build-matrix.json'), 'utf8'));
const app = matrix.apps.find((a) => a.id === appId);
if (!app) {
  console.error(`App not found in build-matrix.json: ${appId}`);
  process.exit(1);
}
const variant = app.variants.find((v) => v.id === variantId);
if (!variant) {
  console.error(`Variant not found for ${appId}: ${variantId}`);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });

function writeMeta(meta) {
  const metaPath = path.join(outDir, `${appId}-${variantId}.meta.json`);
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
  console.log(`Wrote metadata: ${metaPath}`);
}

function getFileExt(filePath) {
  return path.extname(filePath).toLowerCase().replace(/^\./, '') || 'apk';
}

function runJavaJar(jarPath, args, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const javaBin = process.env.JAVA_HOME
      ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
      : 'java';
    const fullArgs = ['-jar', jarPath, ...args];
    console.log(`> java ${fullArgs.join(' ')}`);
    const child = spawn(javaBin, fullArgs, {
      stdio: 'inherit',
      shell: false,
      env: { ...process.env, ...envExtra },
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(jarPath)} exited with code ${code}`));
    });
  });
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
    return { path: `https://github.com/${slug}`, version: 'remote' };
  }
  return { path: bundleRef, version: 'remote' };
}

async function acquireStockApk() {
  // 1. Explicit env override
  if (process.env.STOCK_APK_PATH && fs.existsSync(process.env.STOCK_APK_PATH)) {
    const resolved = path.resolve(process.env.STOCK_APK_PATH);
    return { path: resolved, version: app.recommendedVersion || 'custom', format: getFileExt(resolved) };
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
      // Verify ZIP/APK magic bytes (PK\x03\x04) so HTML anti-bot pages are rejected cleanly
      const fd = fs.openSync(dest, 'r');
      const magic = Buffer.alloc(4);
      fs.readSync(fd, magic, 0, 4, 0);
      fs.closeSync(fd);
      if (magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04) {
        return { path: dest, version: app.recommendedVersion || 'latest', format: ext };
      }
      console.log('Direct URL returned non-ZIP content (possibly HTML gate). Ignoring cleanly.');
      fs.unlinkSync(dest);
    } catch (err) {
      console.log(`Direct URL fetch skipped: ${err instanceof Error ? err.message : err}`);
    }
  }

  // 3. Stock APKs GitHub Release tag — checks .apk, .apkm, .apks, and .xapk!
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
          return { path: dest, version: app.recommendedVersion || 'latest', format: getFileExt(assetName) };
        } catch {
          // Try next extension
        }
      }
    }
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

  // Case B: Patchable app (.apk, .apkm, .apks, .xapk)
  const stock = await acquireStockApk();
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
      bundles: (variant.stages || []).flatMap((s) => s.bundles || []),
      fileName: null,
      fileSize: 0,
      sha256: null,
      builtAt: new Date().toISOString(),
      note: `Drop or upload authentic ${app.packageName}.{apk,apkm,apks,xapk} to the "${matrix.stockReleaseTag || 'stock-apks'}" GitHub Release to enable automated patching.`,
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

  // Merge split bundle (.apkm / .apks / .xapk) into a single universal .apk before patching
  const merged = await mergeSplitBundleIfNeeded(stock.path, tempRoot);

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

  const keystorePath =
    process.env.SMEDIA_KEYSTORE_PATH && fs.existsSync(process.env.SMEDIA_KEYSTORE_PATH)
      ? process.env.SMEDIA_KEYSTORE_PATH
      : null;
  const keystorePass = process.env.SMEDIA_KEYSTORE_PASS || '';
  const keyAlias = process.env.SMEDIA_KEY_ALIAS || '';
  const keyPass = process.env.SMEDIA_KEY_PASS || keystorePass;

  let currentInput = merged.apkPath;
  const usedBundles = [];
  const usedVersions = [];
  if (merged.mergedWithApkEditor && merged.apkEditorVersion) {
    usedVersions.push(`apkeditor:${merged.apkEditorVersion}`);
  }

  for (let i = 0; i < stages.length; i++) {
    const stage = stages[i];
    const isFinal = i === stages.length - 1;
    const { jarPath, version } = await ensureEngineJar(stage.engine);
    usedVersions.push(`${stage.engine}:${version}`);

    const stageOut = isFinal
      ? path.join(outDir, `sMedia-${app.id}-${variant.id}-${(stock.version || 'latest').replace(/[^a-zA-Z0-9._-]/g, '_')}.apk`)
      : path.join(tempRoot, `stage-${i}.apk`);

    const args = ['patch'];
    const stageBundles = [...(stage.bundles || [])];
    // Ensure Morphe official bundle is present on final stage when cloning so "Clone app" patch is available
    if (
      isFinal &&
      sideBySideEnabled &&
      targetPackageName !== app.packageName &&
      stage.engine === 'morphe' &&
      !stageBundles.some((b) => String(b).toLowerCase().includes('morpheapp/morphe-patches'))
    ) {
      stageBundles.push('MorpheApp/morphe-patches');
    }

    for (const b of stageBundles) {
      const resolved = await ensureBundle(b, stage.engine);
      args.push('-p', resolved.path);
      usedBundles.push(`${cleanRepoSlug(b)}@${resolved.version}`);
    }

    args.push('-o', stageOut);

    if (stage.engine === 'morphe') {
      if (stage.prerelease) args.push('--prerelease');
      if (stage.exclusive) args.push('--exclusive');
      if (stage.force) args.push('--force');
      if (stage.continueOnError !== false) args.push('--continue-on-error');
      if (stage.stripLibs) args.push('--striplibs', stage.stripLibs);
    } else {
      if (stage.exclusive) args.push('--exclusive');
      if (stage.force) args.push('--force');
    }

    for (const p of stage.includePatches || []) args.push('-e', p);
    for (const p of stage.excludePatches || []) args.push('-d', p);
    for (const [k, v] of Object.entries(stage.options || {})) args.push(`-O${k}=${v}`);

    // Apply side-by-side package rename on the final stage
    if (isFinal && sideBySideEnabled && targetPackageName !== app.packageName) {
      if (stage.engine === 'morphe') {
        args.push(
          '-e', 'Clone app',
          `-OpackageName=${targetPackageName}`,
          `-OupdatePermissions=${matrix.sideBySide?.updatePermissions !== false ? 'true' : 'false'}`,
          `-OupdateProviders=${matrix.sideBySide?.updateProviders !== false ? 'true' : 'false'}`
        );
      } else {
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

    await runJavaJar(jarPath, args, { MORPHE_DATA_DIR: path.join(cacheDir, 'morphe-data') });
    currentInput = stageOut;
  }

  const stat = fs.statSync(currentInput);
  const sha256 = await computeSha256(currentInput);

  writeMeta({
    appId: app.id,
    packageName: app.packageName,
    originalPackageName: app.packageName,
    patchedPackageName: targetPackageName,
    sideBySide: sideBySideEnabled && targetPackageName !== app.packageName,
    appName: app.name,
    category: app.category,
    variantId: variant.id,
    variantLabel: variant.label,
    patcher: variant.patcher,
    status: 'ready',
    version: stock.version,
    patcherVersion: usedVersions.join(', '),
    sourceFormat: merged.sourceFormat,
    mergedWithApkEditor: merged.mergedWithApkEditor,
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
