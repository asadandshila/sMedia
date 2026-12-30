import fs from 'node:fs';
import path from 'node:path';
import { mapWithConcurrency, resolveLatestRelease, resolveReleaseByTag, writeFileAtomic } from './github-utils.mjs';
import { toSMediaPackageName } from './package-name.mjs';
import { buildApkMirrorUrl, buildApkPureUrl } from './store-links.mjs';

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
const seedMode = opts.seed === 'true';
const matrixPath = path.resolve('pipeline/build-matrix.json');
const metaDir = opts['meta-dir'] ? path.resolve(opts['meta-dir']) : null;
const outPath = path.resolve(opts.out || 'apps/web/public/smedia-manifest.json');

const matrix = JSON.parse(fs.readFileSync(matrixPath, 'utf8'));
const repo = opts.repo || process.env.GITHUB_REPOSITORY || matrix.repository;
const releaseTag = opts['release-tag'] || matrix.releaseTag || 'builds-latest';

const prevManifest = fs.existsSync(outPath)
  ? JSON.parse(fs.readFileSync(outPath, 'utf8'))
  : null;

// Load meta JSONs from CI build artifacts if provided
const metaByKey = new Map();
if (metaDir && fs.existsSync(metaDir)) {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.meta.json')) {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          metaByKey.set(`${parsed.appId}:${parsed.variantId}`, parsed);
        } catch {
          // ignore malformed meta
        }
      }
    }
  };
  walk(metaDir);
}

// Resolve live patcher & companion release tags concurrently (6-worker pool)
const patcherVersions = {};
const trackedList = matrix.trackedRepos || [];
const trackedResults = await mapWithConcurrency(trackedList, 6, async (tr) => {
  const rel = await resolveLatestRelease(tr.repo);
  return { tr, rel };
});
for (const { tr, rel } of trackedResults) {
  if (rel) {
    patcherVersions[tr.id] = {
      repo: tr.repo,
      label: tr.label,
      kind: tr.kind,
      version: rel.tag,
      releaseUrl: rel.releaseUrl,
      assets: rel.assets,
    };
  }
}

const updates = [];
const appsOut = matrix.apps.map((app) => {
  const prevApp = prevManifest?.apps?.find((x) => x.id === app.id);
  const isCompanion = app.category === 'Companions' || app.stockSource?.type === 'github-release';
  const appPatchedPkg = isCompanion
    ? app.packageName
    : app.patchedPackageName || toSMediaPackageName(app.id || app.name);

  const variantsOut = app.variants.map((variant) => {
    const key = `${app.id}:${variant.id}`;
    const ciMeta = metaByKey.get(key);
    const prevVariant = prevApp?.variants?.find((x) => x.id === variant.id);

    // 1. Fresh CI build metadata
    if (ciMeta) {
      const downloadUrl =
        ciMeta.status === 'ready' && ciMeta.fileName && repo && !repo.includes('YOUR_GITHUB_USERNAME')
          ? `https://github.com/${repo}/releases/download/${releaseTag}/${encodeURIComponent(ciMeta.fileName)}`
          : null;

      if (ciMeta.status === 'ready') {
        updates.unshift({
          id: `${app.id}-${variant.id}-${Date.now()}`,
          type: 'apk-build',
          appId: app.id,
          appName: app.name,
          variantLabel: variant.label,
          patcher: variant.patcher,
          version: ciMeta.version,
          summary: `Published ${app.name} (${variant.label}) v${ciMeta.version} via GitHub Actions.`,
          date: ciMeta.builtAt,
          downloadUrl,
        });
      }

      return {
        id: variant.id,
        label: variant.label,
        patcher: variant.patcher,
        features: variant.features || [],
        stages: variant.stages || [],
        status: ciMeta.status,
        version: ciMeta.version || app.recommendedVersion || 'latest',
        patcherVersion: ciMeta.patcherVersion || null,
        patchedPackageName: ciMeta.patchedPackageName || appPatchedPkg,
        sideBySide: ciMeta.sideBySide !== undefined ? Boolean(ciMeta.sideBySide) : (ciMeta.patchedPackageName || appPatchedPkg) !== app.packageName,
        appLabel: ciMeta.appLabel || null,
        abis: Array.isArray(ciMeta.abis) ? ciMeta.abis : [],
        minSdk: ciMeta.minSdk || null,
        targetSdk: ciMeta.targetSdk || null,
        signatureVerified: Boolean(ciMeta.signatureVerified),
        v2Signed: Boolean(ciMeta.v2Signed),
        v3Signed: Boolean(ciMeta.v3Signed),
        signerSha256: ciMeta.signerSha256 || null,
        bundles: ciMeta.bundles || [],
        fileName: ciMeta.fileName || null,
        fileSize: ciMeta.fileSize || 0,
        sha256: ciMeta.sha256 || null,
        sourceFormat: ciMeta.sourceFormat || null,
        mergedWithApkEditor: Boolean(ciMeta.mergedWithApkEditor),
        downloadUrl,
        builtAt: ciMeta.builtAt || new Date().toISOString(),
        note: ciMeta.note || null,
      };
    }

    // 2. Seed mode: populate live authentic GitHub Release APKs for companions immediately!
    if (seedMode && app.stockSource?.type === 'github-release') {
      const liveInfo = patcherVersions[app.id];
      const re = app.stockSource.assetPattern ? new RegExp(app.stockSource.assetPattern, 'i') : /\.apk$/i;
      const asset = liveInfo?.assets?.find((a) => re.test(a.name)) || liveInfo?.assets?.find((a) => a.name.endsWith('.apk'));
      if (liveInfo && asset) {
        updates.push({
          id: `seed-${app.id}-${liveInfo.version}`,
          type: 'companion-release',
          appId: app.id,
          appName: app.name,
          variantLabel: variant.label,
          patcher: variant.patcher,
          version: liveInfo.version,
          summary: `Live GitHub Release ready for ${app.name} ${liveInfo.version}.`,
          date: new Date().toISOString(),
          downloadUrl: asset.url,
        });
        return {
          id: variant.id,
          label: variant.label,
          patcher: variant.patcher,
          features: variant.features || [],
          stages: [],
          status: 'ready',
          version: liveInfo.version,
          patcherVersion: liveInfo.version,
          bundles: [app.stockSource.repo],
          fileName: asset.name,
          fileSize: asset.size || 0,
          sha256: null,
          downloadUrl: asset.url,
          builtAt: new Date().toISOString(),
          note: 'Direct authentic GitHub Release APK.',
        };
      }
    }

    // 3. Preserve previous ready build if not rebuilt in this run
    if (prevVariant && prevVariant.status === 'ready') {
      return { ...prevVariant, features: variant.features || prevVariant.features, stages: variant.stages || prevVariant.stages };
    }

    // 4. Default awaiting-stock-apk / ready-to-configure state
    const expectedDownload =
      repo && !repo.includes('YOUR_GITHUB_USERNAME')
        ? `https://github.com/${repo}/releases/tag/${releaseTag}`
        : null;

    return {
      id: variant.id,
      label: variant.label,
      patcher: variant.patcher,
      features: isCompanion
        ? variant.features || []
        : Array.from(new Set([...(variant.features || []), `Side-by-Side (${appPatchedPkg})`])),
      stages: variant.stages || [],
      status: 'awaiting-stock-apk',
      version: app.recommendedVersion || 'latest',
      patchedPackageName: variant.patchedPackageName || appPatchedPkg,
      patcherVersion:
        variant.patcher === 'revanced'
          ? patcherVersions['revanced-cli']?.version || null
          : patcherVersions['morphe-patches']?.version || patcherVersions['morphe-desktop']?.version || null,
      bundles: (variant.stages || []).flatMap((s) => s.bundles || []),
      fileName: null,
      fileSize: 0,
      sha256: null,
      downloadUrl: expectedDownload,
      builtAt: null,
      note: `CI auto-fetch via apkeep pending — or upload custom ${app.stockSource?.assetName || `${app.packageName}.apk`} to "${matrix.stockReleaseTag || 'stock-apks'}" to override.`,
    };
  });

  const firstReadyVariant = variantsOut.find((v) => v.status === 'ready');
  const resolvedPatchedPkg = firstReadyVariant?.patchedPackageName || appPatchedPkg;
  const resolvedSideBySide =
    firstReadyVariant?.sideBySide !== undefined
      ? Boolean(firstReadyVariant.sideBySide)
      : !isCompanion && resolvedPatchedPkg !== app.packageName;

  return {
    id: app.id,
    packageName: app.packageName,
    patchedPackageName: resolvedPatchedPkg,
    sideBySide: resolvedSideBySide,
    name: app.name,
    category: app.category,
    description: app.description,
    iconUrl: app.iconUrl || null,
    recommendedVersion: app.recommendedVersion || null,
    apkMirrorUrl: isCompanion
      ? app.apkMirrorUrl || `https://github.com/${app.stockSource?.repo}/releases`
      : app.apkMirrorUrl || buildApkMirrorUrl(app.packageName),
    apkPureUrl: isCompanion
      ? app.apkPureUrl || `https://github.com/${app.stockSource?.repo}/releases`
      : app.apkPureUrl || buildApkPureUrl(app.packageName),
    stockAssetName: app.stockSource?.assetName || null,
    variants: variantsOut,
  };
});

// Add patcher version entries into updates feed
for (const pv of Object.values(patcherVersions)) {
  if (pv.kind === 'cli' || pv.kind === 'patches') {
    updates.push({
      id: `patcher-${pv.repo}-${pv.version}`,
      type: 'patcher-release',
      appId: null,
      appName: pv.label,
      variantLabel: pv.kind.toUpperCase(),
      patcher: pv.repo.startsWith('ReVanced/') ? 'revanced' : 'morphe',
      version: pv.version,
      summary: `Latest upstream release detected: ${pv.label} ${pv.version}.`,
      date: new Date().toISOString(),
      downloadUrl: pv.releaseUrl,
    });
  }
}

const desktopPkgPath = path.resolve('apps/desktop/package.json');
const desktopVersion = fs.existsSync(desktopPkgPath)
  ? JSON.parse(fs.readFileSync(desktopPkgPath, 'utf8')).version || '2.3.0'
  : '2.3.0';

function compareSemver(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const clientsRepo = repo && !repo.includes('YOUR_GITHUB_USERNAME') ? repo : 'asadandshila/sMedia';
const clientsTag = 'clients-latest';
const [liveClientsRel, customRel] = await Promise.all([
  resolveLatestRelease(clientsRepo),
  clientsRepo && !clientsRepo.includes('YOUR_GITHUB_USERNAME')
    ? resolveReleaseByTag(clientsRepo, 'custom-builds')
    : Promise.resolve(null),
]);
const clientTagVer =
  liveClientsRel?.tag?.replace(/^v/i, '') && /^\d+\.\d+/.test(liveClientsRel.tag.replace(/^v/i, ''))
    ? liveClientsRel.tag.replace(/^v/i, '')
    : desktopVersion;
const resolvedClientVersion = compareSemver(desktopVersion, clientTagVer) >= 0 ? desktopVersion : clientTagVer;

// Index any on-demand APKs published to the "custom-builds" release so every app
// built through Custom App Build shows up directly as "Ready to download" across all clients.
const customBuilds = [];
if (customRel && Array.isArray(customRel.assets)) {
    for (const asset of customRel.assets) {
      if (!/\.apk$/i.test(asset.name)) continue;
      const m = asset.name.match(/^sMedia-(.+)-custom-(.+)\.apk$/i);
      const rawSlug = m ? m[1] : asset.name.replace(/\.apk$/i, '');
      const ver = m ? m[2] : 'custom';
      const niceName = rawSlug
        .split(/[-_]+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      customBuilds.push({
        id: rawSlug,
        name: niceName || rawSlug,
        version: ver,
        fileName: asset.name,
        fileSize: asset.size || 0,
        downloadUrl: asset.url,
        builtAt: asset.updatedAt || customRel.publishedAt || new Date().toISOString(),
      });
    }
  }

const signerSet = new Set();
let anyV2 = false;
let anyV3 = false;
for (const a of appsOut) {
  for (const v of a.variants) {
    if (v.signerSha256) signerSet.add(v.signerSha256);
    if (v.v2Signed) anyV2 = true;
    if (v.v3Signed) anyV3 = true;
  }
}
const signingScheme = anyV2 && anyV3 ? 'v2+v3' : anyV3 ? 'v3' : 'v2';

const manifest = {
  schemaVersion: 2,
  generatedAt: new Date().toISOString(),
  repository: repo,
  releaseTag,
  stockReleaseTag: matrix.stockReleaseTag || 'stock-apks',
  acceptedFormats: matrix.acceptedFormats || ['apk', 'apkm', 'apks', 'xapk'],
  sideBySide: matrix.sideBySide || { enabled: true, pattern: 'smedia.{app}.com' },
  signing: {
    scheme: signingScheme,
    persistentKey: signerSet.size === 1,
    signerSha256: signerSet.size > 0 ? Array.from(signerSet)[0] : null,
  },
  customBuilds,
  clients: {
    version: resolvedClientVersion,
    releaseTag: clientsTag,
    releaseUrl: `https://github.com/${clientsRepo}/releases/tag/${clientsTag}`,
    windowsInstallerUrl: `https://github.com/${clientsRepo}/releases/download/${clientsTag}/sMedia-Setup.exe`,
    windowsPortableUrl: `https://github.com/${clientsRepo}/releases/download/${clientsTag}/sMedia.exe`,
    androidApkUrl: `https://github.com/${clientsRepo}/releases/download/${clientsTag}/sMedia.apk`,
    updatedAt: new Date().toISOString(),
  },
  categories: matrix.categories,
  patchers: matrix.patchers.map((p) => ({
    ...p,
    latestVersion:
      p.id === 'morphe' || p.id === 'universal'
        ? patcherVersions['morphe-patches']?.version || patcherVersions['morphe-desktop']?.version || null
        : p.id === 'revanced'
          ? patcherVersions['revanced-cli']?.version || patcherVersions['revanced-patches']?.version || null
          : null,
    cliVersion:
      p.id === 'morphe' || p.id === 'universal'
        ? patcherVersions['morphe-desktop']?.version || null
        : p.id === 'revanced'
          ? patcherVersions['revanced-cli']?.version || null
          : null,
  })),
  apps: appsOut,
  updates: [...updates, ...(prevManifest?.updates || [])]
    .filter((u, idx, arr) => arr.findIndex((x) => x.id === u.id) === idx)
    .slice(0, 60),
};

writeFileAtomic(outPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Generated manifest: ${outPath} (${manifest.apps.length} apps, ${manifest.updates.length} updates)`);
