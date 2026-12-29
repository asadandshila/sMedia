import fs from 'node:fs';
import path from 'node:path';
import { toSMediaPackageName } from './package-name.mjs';

const CATALOG_URL = 'https://morphe-patches.software/data/catalog.json';
const OUT_PATH = path.resolve(process.argv[2] || 'apps/web/public/apps-catalog.json');

console.log(`Fetching full catalog from ${CATALOG_URL}...`);
const res = await fetch(CATALOG_URL, {
  headers: { 'User-Agent': 'sMedia-Catalog-Builder/2.4' },
  signal: AbortSignal.timeout(30000),
});
if (!res.ok) {
  throw new Error(`Failed to fetch catalog.json: HTTP ${res.status} ${res.statusText}`);
}

const raw = await res.json();
const store = raw.store || {};
const compatList = Array.isArray(raw.compatibilities) ? raw.compatibilities : [];
const featuredSet = new Set(Array.isArray(raw.featured) ? raw.featured : []);

// Map packageName -> { name, versions }
const compatVersionsByPkg = new Map();
const compatNamesByPkg = new Map();
for (const c of compatList) {
  if (!c?.packageName) continue;
  if (c.name && !compatNamesByPkg.has(c.packageName)) {
    compatNamesByPkg.set(c.packageName, c.name);
  }
  if (!compatVersionsByPkg.has(c.packageName)) {
    compatVersionsByPkg.set(c.packageName, new Set());
  }
  const set = compatVersionsByPkg.get(c.packageName);
  for (const t of c.targets || []) {
    if (t?.version && t.version !== 'null') set.add(String(t.version));
  }
}

// Official pinned bundles
const bundles = [
  {
    r: 'MorpheApp/morphe-patches',
    n: 'Morphe Official',
    d: 'Official Morphe patches for YouTube, YouTube Music, and Reddit.',
    pc: 100,
    s: 5000,
    u: Date.now(),
    o: 1,
    t: ['com.google.android.youtube', 'com.google.android.apps.youtube.music', 'com.reddit.frontpage'],
  },
  {
    r: 'ReVanced/revanced-patches',
    n: 'ReVanced Official',
    d: 'Official ReVanced .rvp patches for YouTube, Spotify, TikTok, X, Reddit, and 60+ apps.',
    pc: 250,
    s: 25000,
    u: Date.now(),
    o: 1,
    t: [
      'com.google.android.youtube',
      'com.google.android.apps.youtube.music',
      'com.reddit.frontpage',
      'com.spotify.music',
      'com.zhiliaoapp.musically',
      'com.twitter.android',
      'com.instagram.android',
      'tv.twitch.android.app',
      'com.google.android.apps.photos',
      'com.duolingo',
    ],
  },
];

const seenRepos = new Set(bundles.map((b) => b.r.toLowerCase()));
const appMap = new Map();

function ensureApp(pkg) {
  let entry = appMap.get(pkg);
  if (!entry) {
    const meta = store[pkg] || {};
    const versions = Array.from(compatVersionsByPkg.get(pkg) || []).slice(-6).reverse();
    const displayName = meta.name || compatNamesByPkg.get(pkg) || pkg;
    entry = {
      p: pkg,
      sp: toSMediaPackageName(displayName !== pkg ? displayName : pkg),
      n: displayName,
      c: meta.category || 'Other',
      i: meta.iconUrl || '',
      ins: meta.installs || 0,
      f: featuredSet.has(pkg) ? 1 : 0,
      v: versions[0] || '',
      vs: versions,
      bc: 0,
      pc: 0,
      u: 0,
      b: [], // top bundle repos
    };
    appMap.set(pkg, entry);
  }
  return entry;
}

// Seed official targets
for (const ob of bundles) {
  for (const pkg of ob.t) {
    const app = ensureApp(pkg);
    app.bc += 1;
    app.pc += Math.min(ob.pc, 25);
    app.u = Math.max(app.u, ob.u);
    app.b.push({ r: ob.r, n: ob.n, s: ob.s, pc: ob.pc, o: 1 });
  }
}

for (const b of raw.bundles || []) {
  if (!b?.repo) continue;
  const key = b.repo.toLowerCase();
  if (seenRepos.has(key)) continue;
  seenRepos.add(key);

  const targets = Array.isArray(b.targetApps) ? b.targetApps.filter((t) => t && t !== '*') : [];
  const bundlePatches = Array.isArray(b.patches) ? b.patches : [];
  const patchCount = b.patchCount ?? bundlePatches.length;

  bundles.push({
    r: b.repo,
    n: b.name || b.repo.split('/')[1] || b.repo,
    d: (b.repoDescription || '').slice(0, 180),
    pc: patchCount,
    s: b.stars || 0,
    u: b.updatedAt || 0,
    ...(b.avatarUrl ? { av: b.avatarUrl } : {}),
    t: targets.slice(0, 20),
  });

  for (const pkg of targets) {
    const app = ensureApp(pkg);
    app.bc += 1;
    app.pc += patchCount > 0 ? Math.min(patchCount, 40) : 1;
    if (b.updatedAt && b.updatedAt > app.u) app.u = b.updatedAt;
    app.b.push({
      r: b.repo,
      n: b.name || b.repo.split('/')[1] || b.repo,
      s: b.stars || 0,
      pc: patchCount,
    });
  }
}

// Sort apps: featured first, then bundle count desc, then installs desc
const apps = Array.from(appMap.values()).map((a) => {
  a.b.sort((x, y) => (y.o || 0) - (x.o || 0) || y.s - x.s || y.pc - x.pc);
  return {
    p: a.p,
    sp: a.sp,
    n: a.n,
    c: a.c,
    ...(a.i ? { i: a.i } : {}),
    ins: a.ins,
    ...(a.f ? { f: 1 } : {}),
    ...(a.v ? { v: a.v } : {}),
    ...(a.vs.length ? { vs: a.vs } : {}),
    bc: a.bc,
    pc: a.pc,
    u: a.u,
    b: a.b.slice(0, 8),
  };
});

apps.sort((a, b) => (b.f || 0) - (a.f || 0) || b.bc - a.bc || b.ins - a.ins || a.n.localeCompare(b.n));

// Sort bundles: official first, then stars desc
bundles.sort((a, b) => (b.o || 0) - (a.o || 0) || b.s - a.s || b.u - a.u);

const catCounts = new Map();
for (const a of apps) {
  catCounts.set(a.c, (catCounts.get(a.c) || 0) + 1);
}
const categories = Array.from(catCounts.entries())
  .map(([name, count]) => ({ name, count }))
  .sort((a, b) => b.count - a.count);

const payload = {
  schemaVersion: 2,
  generatedAt: new Date().toISOString(),
  source: CATALOG_URL,
  totalApps: apps.length,
  totalBundles: bundles.length,
  categories,
  apps,
  bundles,
};

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(payload), 'utf8');
const bytes = fs.statSync(OUT_PATH).size;
console.log(
  `Generated ${OUT_PATH}: ${apps.length} apps, ${bundles.length} bundles, ${categories.length} categories (${(bytes / 1024).toFixed(0)} KB raw)`
);
