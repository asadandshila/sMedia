import type {
  AppsCatalog,
  CommunityBundle,
  PipelineConfig,
  SMediaManifest,
  WorkflowRun,
} from '../types';

const CONFIG_KEY = 'smedia-pipeline-config-v2';
const CATALOG_URL = 'https://morphe-patches.software/data/catalog.json';

function detectGitHubPagesRepo(): string {
  try {
    const { hostname, pathname } = window.location;
    if (hostname.endsWith('.github.io')) {
      const owner = hostname.replace(/\.github\.io$/, '');
      const seg = pathname.split('/').filter(Boolean)[0];
      if (owner && seg) return `${owner}/${seg}`;
    }
  } catch {
    // ignore
  }
  return '';
}

export function loadPipelineConfig(): PipelineConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PipelineConfig>;
      return {
        repo: parsed.repo || detectGitHubPagesRepo() || 'asadandshila/sMedia',
        manifestUrl: parsed.manifestUrl || '',
        githubToken: parsed.githubToken || '',
      };
    }
  } catch {
    // ignore
  }
  return {
    repo: detectGitHubPagesRepo() || 'asadandshila/sMedia',
    manifestUrl: '',
    githubToken: '',
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export const WEB_APP_VERSION = '2.8.0';

export function savePipelineConfig(cfg: PipelineConfig): void {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
}

export function openExternalUrl(url: string): void {
  if (window.smediaDesktop?.openExternal) {
    window.smediaDesktop.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val >= 100 || i === 0 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
}

export function formatRelativeTime(isoOrMs?: string | number | null): string {
  if (!isoOrMs) return 'Not built yet';
  const ts = typeof isoOrMs === 'string' ? new Date(isoOrMs).getTime() : isoOrMs;
  if (!Number.isFinite(ts)) return 'Unknown';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

/**
 * Loads smedia-manifest.json from:
 * 1. Custom manifestUrl override
 * 2. Configured GitHub repository (raw main + builds-latest release fallback)
 * 3. Bundled local ./smedia-manifest.json (always works offline / on GitHub Pages / in Electron!)
 */
export async function fetchManifest(config: PipelineConfig): Promise<{
  manifest: SMediaManifest;
  source: string;
}> {
  const candidates: Array<{ url: string; label: string }> = [];
  if (config.manifestUrl.trim()) {
    candidates.push({ url: config.manifestUrl.trim(), label: 'Custom Manifest URL' });
  }
  const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (cleanRepo && /^[^/]+\/[^/]+$/.test(cleanRepo) && !cleanRepo.includes('YOUR_GITHUB_USERNAME')) {
    candidates.push({
      url: `https://raw.githubusercontent.com/${cleanRepo}/main/apps/web/public/smedia-manifest.json`,
      label: `${cleanRepo} (main)`,
    });
    candidates.push({
      url: `https://github.com/${cleanRepo}/releases/download/builds-latest/smedia-manifest.json`,
      label: `${cleanRepo} (builds-latest)`,
    });
  }
  candidates.push({ url: './smedia-manifest.json', label: 'Bundled feed' });

  let lastErr: unknown = null;
  for (const cand of candidates) {
    try {
      const res = await fetch(cand.url, { cache: 'no-store' });
      if (!res.ok) continue;
      const data = (await res.json()) as SMediaManifest;
      if (data && Array.isArray(data.apps)) {
        return { manifest: data, source: cand.label };
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Could not load smedia-manifest.json');
}

/**
 * Loads the full compact catalog (2,569+ apps & 971+ patch bundles).
 * Prefers local/static ./apps-catalog.json (instant on Reverhost, GitHub Pages & Desktop),
 * or custom GitHub repo raw file if the user switched repositories.
 */
export async function fetchAppsCatalog(config: PipelineConfig, force = false): Promise<AppsCatalog> {
  const candidates: string[] = [];
  const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const isCustomRepo =
    Boolean(cleanRepo) &&
    /^[^/]+\/[^/]+$/.test(cleanRepo) &&
    !cleanRepo.includes('YOUR_GITHUB_USERNAME') &&
    cleanRepo.toLowerCase() !== 'asadandshila/smedia';

  if (isCustomRepo) {
    candidates.push(`https://raw.githubusercontent.com/${cleanRepo}/main/apps/web/public/apps-catalog.json`);
  }
  candidates.push('./apps-catalog.json');
  if (!isCustomRepo && cleanRepo && /^[^/]+\/[^/]+$/.test(cleanRepo)) {
    candidates.push(`https://raw.githubusercontent.com/${cleanRepo}/main/apps/web/public/apps-catalog.json`);
  }

  let lastErr: unknown = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url, { cache: force ? 'no-store' : 'default' });
      if (!res.ok) continue;
      const data = (await res.json()) as AppsCatalog;
      if (data && Array.isArray(data.apps) && Array.isArray(data.bundles)) {
        return data;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Could not load apps-catalog.json');
}

export function catalogBundlesToCommunity(catalog: AppsCatalog): CommunityBundle[] {
  return catalog.bundles.map((b) => ({
    repo: b.r,
    name: b.n || b.r.split('/')[1] || b.r,
    author: b.r.split('/')[0] || '',
    description: b.d || '',
    patchCount: b.pc || 0,
    stars: b.s || 0,
    updatedAt: b.u || 0,
    avatarUrl: b.av,
    targetApps: Array.isArray(b.t) ? b.t : [],
    isOfficial: Boolean(b.o),
  }));
}

export function formatCompactCount(num?: number | null): string {
  if (!num || num <= 0) return '';
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(num >= 10_000_000_000 ? 0 : 1)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(num >= 10_000_000 ? 0 : 1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(num >= 10_000 ? 0 : 1)}K`;
  return String(num);
}

/**
 * Loads the live 970+ community patch bundles catalog from morphe-patches.software.
 * Never capped to 400 items — keeps the full live index in memory.
 */
export async function fetchCommunityBundles(): Promise<CommunityBundle[]> {
  const res = await fetch(CATALOG_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Catalog fetch failed (${res.status})`);
  const data = (await res.json()) as {
    bundles?: Array<{
      repo: string;
      name?: string;
      author?: string;
      repoDescription?: string;
      patchCount?: number;
      stars?: number;
      updatedAt?: number;
      avatarUrl?: string;
      bundleIconUrl?: string;
      targetApps?: string[];
    }>;
  };

  const official: CommunityBundle[] = [
    {
      repo: 'MorpheApp/morphe-patches',
      name: 'Morphe Official',
      author: 'MorpheApp',
      description: 'Official Morphe patches for YouTube, YouTube Music, and Reddit.',
      patchCount: 100,
      stars: 5000,
      updatedAt: Date.now(),
      targetApps: ['com.google.android.youtube', 'com.google.android.apps.youtube.music', 'com.reddit.frontpage'],
      isOfficial: true,
    },
    {
      repo: 'ReVanced/revanced-patches',
      name: 'ReVanced Official',
      author: 'ReVanced',
      description: 'Official ReVanced .rvp patches for YouTube, Spotify, TikTok, X, Reddit, and 60+ apps.',
      patchCount: 250,
      stars: 25000,
      updatedAt: Date.now(),
      targetApps: ['com.google.android.youtube', 'com.spotify.music', 'com.reddit.frontpage', 'com.zhiliaoapp.musically', 'com.twitter.android'],
      isOfficial: true,
    },
  ];

  const items: CommunityBundle[] = [...official];
  const seen = new Set(official.map((o) => o.repo.toLowerCase()));

  for (const b of data.bundles || []) {
    if (!b?.repo || seen.has(b.repo.toLowerCase())) continue;
    seen.add(b.repo.toLowerCase());
    items.push({
      repo: b.repo,
      name: b.name || b.repo.split('/')[1] || b.repo,
      author: b.author || b.repo.split('/')[0] || '',
      description: b.repoDescription || '',
      patchCount: b.patchCount || 0,
      stars: b.stars || 0,
      updatedAt: b.updatedAt || 0,
      avatarUrl: b.avatarUrl,
      bundleIconUrl: b.bundleIconUrl,
      targetApps: Array.isArray(b.targetApps) ? b.targetApps : [],
    });
  }

  items.sort((a, b) => {
    if (a.isOfficial && !b.isOfficial) return -1;
    if (!a.isOfficial && b.isOfficial) return 1;
    return b.stars - a.stars || b.updatedAt - a.updatedAt;
  });

  return items;
}

export async function fetchWorkflowRuns(config: PipelineConfig): Promise<WorkflowRun[]> {
  const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!cleanRepo || !/^[^/]+\/[^/]+$/.test(cleanRepo) || cleanRepo.includes('YOUR_GITHUB_USERNAME')) {
    return [];
  }
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
  if (config.githubToken.trim()) {
    headers.Authorization = `Bearer ${config.githubToken.trim()}`;
  }
  const res = await fetch(`https://api.github.com/repos/${cleanRepo}/actions/runs?per_page=10`, { headers });
  if (!res.ok) throw new Error(`GitHub Actions API returned ${res.status}`);
  const data = (await res.json()) as { workflow_runs?: WorkflowRun[] };
  return data.workflow_runs || [];
}

export async function triggerCustomBuildWorkflow(
  config: PipelineConfig,
  inputs: {
    package_name: string;
    app_name: string;
    custom_app_name?: string;
    custom_icon_url?: string;
    patched_package_name?: string;
    side_by_side: boolean;
    bundles: string[];
    target_version?: string;
    strip_libs?: string;
    force?: boolean;
    exclusive?: boolean;
    include_patches?: string[];
    exclude_patches?: string[];
    options?: Record<string, string>;
  }
): Promise<void> {
  const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!cleanRepo || !config.githubToken.trim()) {
    throw new Error('Add a GitHub PAT in Pipeline & Settings (or use Local Build inside sMedia Desktop with zero token).');
  }
  const res = await fetch(
    `https://api.github.com/repos/${cleanRepo}/actions/workflows/custom-build.yml/dispatches`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.githubToken.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ref: 'main',
        inputs: {
          package_name: inputs.package_name,
          app_name: inputs.app_name,
          custom_app_name: inputs.custom_app_name || '',
          custom_icon_url:
            inputs.custom_icon_url && /^https?:\/\//i.test(inputs.custom_icon_url)
              ? inputs.custom_icon_url
              : '',
          patched_package_name: inputs.patched_package_name || '',
          side_by_side: Boolean(inputs.side_by_side),
          bundles: inputs.bundles.join(','),
          target_version: inputs.target_version || 'latest',
          strip_libs: inputs.strip_libs || '',
          force: Boolean(inputs.force ?? true),
          exclusive: Boolean(inputs.exclusive ?? false),
          include_patches_json: JSON.stringify(inputs.include_patches || []),
          exclude_patches_json: JSON.stringify(inputs.exclude_patches || []),
          options_json: JSON.stringify(inputs.options || {}),
        },
      }),
    }
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Custom build dispatch failed (${res.status}): ${txt.slice(0, 160)}`);
  }
}

export async function triggerBuildWorkflow(
  config: PipelineConfig,
  inputs: { app_filter?: string; patcher_filter?: string; force_rebuild?: boolean } = {}
): Promise<void> {
  const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!cleanRepo || !config.githubToken.trim()) {
    throw new Error('Configure both your GitHub repository (owner/repo) and a GitHub Token with workflow scope in Settings.');
  }
  const res = await fetch(
    `https://api.github.com/repos/${cleanRepo}/actions/workflows/build-apks.yml/dispatches`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.githubToken.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ref: 'main',
        inputs: {
          app_filter: inputs.app_filter || '',
          patcher_filter: inputs.patcher_filter || 'all',
          force_rebuild: Boolean(inputs.force_rebuild ?? true),
        },
      }),
    }
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Dispatch failed (${res.status}): ${txt.slice(0, 160)}`);
  }
}

export async function commitMatrixEntryToGitHub(
  config: PipelineConfig,
  newAppEntry: Record<string, unknown>
): Promise<void> {
  const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!cleanRepo || !config.githubToken.trim()) {
    throw new Error('Configure both your GitHub repository (owner/repo) and a GitHub Token (contents: write) in Settings.');
  }
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.githubToken.trim()}`,
    'Content-Type': 'application/json',
  };
  const fileUrl = `https://api.github.com/repos/${cleanRepo}/contents/pipeline/build-matrix.json`;
  const getRes = await fetch(fileUrl, { headers });
  if (!getRes.ok) throw new Error(`Could not fetch build-matrix.json (${getRes.status})`);
  const meta = (await getRes.json()) as { sha: string; content: string };
  const decoded = JSON.parse(atob(meta.content.replace(/\n/g, ''))) as {
    apps: Array<{ id: string; variants?: Array<Record<string, unknown>> }>;
    [k: string]: unknown;
  };

  const targetId = String(newAppEntry.id || '');
  const idx = decoded.apps.findIndex((a) => a.id === targetId);
  if (idx >= 0) {
    decoded.apps[idx] = newAppEntry as { id: string; variants?: Array<Record<string, unknown>> };
  } else {
    decoded.apps.push(newAppEntry as { id: string; variants?: Array<Record<string, unknown>> });
  }

  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(decoded, null, 2) + '\n')));
  const putRes = await fetch(fileUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: `chore(matrix): add/update universal recipe for ${targetId}`,
      content: encoded,
      sha: meta.sha,
    }),
  });
  if (!putRes.ok) {
    const txt = await putRes.text().catch(() => '');
    throw new Error(`Commit failed (${putRes.status}): ${txt.slice(0, 160)}`);
  }
}

/**
 * Uploads a stock bundle (.apk / .apkm / .apks / .xapk) once to the user's
 * GitHub "stock-apks" Release so automated CI builds reuse it without re-downloading.
 */
export async function uploadStockBundleToGitHub(
  config: PipelineConfig,
  bytes: ArrayBuffer | Uint8Array | File,
  assetName: string,
  stockTag = 'stock-apks'
): Promise<{ releaseUrl: string; assetUrl: string }> {
  const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (!cleanRepo || !config.githubToken.trim()) {
    throw new Error('Configure your GitHub repository (owner/repo) and a GitHub Token (contents: write) in Pipeline & Settings.');
  }
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.githubToken.trim()}`,
  };

  // Ensure stock-apks release exists
  let release: { id: number; html_url: string; assets: Array<{ id: number; name: string }> } | null = null;
  const getRes = await fetch(`https://api.github.com/repos/${cleanRepo}/releases/tags/${stockTag}`, { headers });
  if (getRes.ok) {
    release = await getRes.json();
  } else if (getRes.status === 404) {
    const createRes = await fetch(`https://api.github.com/repos/${cleanRepo}/releases`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_name: stockTag,
        name: 'sMedia Stock APK Vault',
        body: 'Cached authentic stock .apk / .apkm / .apks / .xapk bundles used by automated GitHub Actions builds.',
        prerelease: true,
      }),
    });
    if (!createRes.ok) {
      throw new Error(`Failed to create "${stockTag}" release (${createRes.status}).`);
    }
    release = await createRes.json();
  } else {
    throw new Error(`GitHub Release lookup failed (${getRes.status}).`);
  }

  if (!release) throw new Error('Could not resolve target GitHub Release.');

  // Delete older asset with same base package name across all bundle formats
  const basePkg = assetName.replace(/\.(apk|apkm|apks|xapk)$/i, '');
  for (const existing of release.assets || []) {
    if (existing.name === assetName || existing.name.startsWith(`${basePkg}.`)) {
      await fetch(`https://api.github.com/repos/${cleanRepo}/releases/assets/${existing.id}`, {
        method: 'DELETE',
        headers,
      });
    }
  }

  const uploadUrl = `https://uploads.github.com/repos/${cleanRepo}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`;
  const body: BodyInit = bytes instanceof Uint8Array ? new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer]) : bytes;
  const upRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/octet-stream',
    },
    body,
  });
  if (!upRes.ok) {
    const txt = await upRes.text().catch(() => '');
    throw new Error(`Asset upload failed (${upRes.status}): ${txt.slice(0, 160)}`);
  }
  const uploaded = (await upRes.json()) as { browser_download_url: string };
  return { releaseUrl: release.html_url, assetUrl: uploaded.browser_download_url };
}
