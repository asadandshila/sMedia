import fs from 'node:fs';
import path from 'node:path';
import { isValidAndroidPackage } from './package-name.mjs';
import { buildApkMirrorUrl, buildApkPureUrl } from './store-links.mjs';

const errors = [];

function checkUrl(ctx, label, url, validator) {
  if (!url || typeof url !== 'string') {
    errors.push(`${ctx}: missing ${label}`);
    return;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    errors.push(`${ctx}: invalid ${label} URL "${url}"`);
    return;
  }
  if (parsed.protocol !== 'https:') {
    errors.push(`${ctx}: ${label} must use https:// ("${url}")`);
    return;
  }
  const msg = validator(parsed, url);
  if (msg) errors.push(`${ctx}: ${label} ${msg} ("${url}")`);
}

function validateStoreUrls(ctx, app, isCompanion) {
  const pkg = String(app.packageName || '').trim();
  if (!isValidAndroidPackage(pkg)) {
    errors.push(`${ctx}: invalid packageName "${pkg}"`);
  }

  if (isCompanion) {
    for (const [label, u] of [
      ['apkMirrorUrl', app.apkMirrorUrl],
      ['apkPureUrl', app.apkPureUrl],
    ]) {
      checkUrl(ctx, label, u, (parsed) => {
        if (parsed.hostname !== 'github.com' || !parsed.pathname.includes('/releases')) {
          return 'should link to official GitHub releases';
        }
        return null;
      });
    }
    return;
  }

  checkUrl(ctx, 'apkMirrorUrl', app.apkMirrorUrl, (parsed, raw) => {
    if (parsed.hostname !== 'www.apkmirror.com' && parsed.hostname !== 'apkmirror.com') {
      return 'must point to apkmirror.com';
    }
    if (parsed.pathname === '/' && parsed.searchParams.has('s') && parsed.searchParams.get('searchtype') !== 'apk') {
      return 'uses bare /?s= without searchtype=apk';
    }
    if (parsed.pathname === '/' && !raw.includes(encodeURIComponent(pkg)) && !raw.includes(pkg)) {
      return `search URL does not contain package ${pkg}`;
    }
    return null;
  });

  checkUrl(ctx, 'apkPureUrl', app.apkPureUrl, (parsed) => {
    if (parsed.hostname !== 'apkpure.com' && parsed.hostname !== 'www.apkpure.com') {
      return 'must point to apkpure.com';
    }
    const decoded = decodeURIComponent(`${parsed.pathname}${parsed.search}`);
    if (!decoded.toLowerCase().includes(pkg.toLowerCase())) {
      return `does not reference package ${pkg}`;
    }
    return null;
  });
}

// 1. Audit pipeline/build-matrix.json
const matrixPath = path.resolve('pipeline/build-matrix.json');
const matrix = JSON.parse(fs.readFileSync(matrixPath, 'utf8'));
for (const app of matrix.apps || []) {
  const isCompanion = app.category === 'Companions' || app.stockSource?.type === 'github-release';
  validateStoreUrls(`matrix:${app.id}`, app, isCompanion);
}

// 2. Audit apps/web/public/smedia-manifest.json
const manifestPath = path.resolve('apps/web/public/smedia-manifest.json');
let manifestCount = 0;
if (fs.existsSync(manifestPath)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifestCount = (manifest.apps || []).length;
  for (const app of manifest.apps || []) {
    const isCompanion = app.category === 'Companions';
    validateStoreUrls(`manifest:${app.id}`, app, isCompanion);
  }
}

// 3. Audit apps/web/public/apps-catalog.json (2,579+ apps)
const catalogPath = path.resolve('apps/web/public/apps-catalog.json');
let catalogCount = 0;
if (fs.existsSync(catalogPath)) {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  catalogCount = (catalog.apps || []).length;
  for (const app of catalog.apps || []) {
    const pkg = String(app?.p || '').trim();
    if (!isValidAndroidPackage(pkg)) {
      errors.push(`catalog:${app?.n || 'unknown'}: invalid packageName "${pkg}"`);
      continue;
    }
    const mm = buildApkMirrorUrl(pkg);
    const pp = buildApkPureUrl(pkg);
    if (!mm.startsWith('https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s=')) {
      errors.push(`catalog:${pkg}: malformed APKMirror URL "${mm}"`);
    }
    if (!pp.startsWith('https://apkpure.com/search?q=')) {
      errors.push(`catalog:${pkg}: malformed APKPure URL "${pp}"`);
    }
  }
}

if (errors.length > 0) {
  console.error(`FAIL: Found ${errors.length} link issue(s):`);
  for (const e of errors.slice(0, 40)) console.error(`  - ${e}`);
  if (errors.length > 40) console.error(`  ... and ${errors.length - 40} more`);
  process.exit(1);
}

console.log(
  `LINKS_OK: matrix=${matrix.apps.length} apps, manifest=${manifestCount} apps, catalog=${catalogCount} apps — all APKMirror, APKPure, and companion release links verified.`
);
