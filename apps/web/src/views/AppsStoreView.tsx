import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Combine,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { LinkAutoLoaderBar } from '../components/LinkAutoLoaderBar';
import type { InspectedBundle } from '../services/bundleInspector';
import {
  formatBytes,
  formatCompactCount,
  formatRelativeTime,
  openExternalUrl,
} from '../services/feed';
import { toSMediaPackageName } from '../services/packageName';
import { buildApkMirrorUrl, buildApkPureUrl } from '../services/storeLinks';
import type {
  AdbDevice,
  AppsCatalog,
  FullCatalogApp,
  LocalCustomBuild,
  ManifestApp,
  ManifestVariant,
  MergerPrefill,
  SMediaManifest,
} from '../types';

interface AppsStoreViewProps {
  manifest: SMediaManifest | null;
  catalog: AppsCatalog | null;
  loadingCatalog: boolean;
  adbDevices: AdbDevice[];
  watchingDownloads: boolean;
  onToggleWatch: () => void;
  onBundleLoaded: (bundle: InspectedBundle) => void;
  onOpenMerger: (prefill: MergerPrefill) => void;
  onOpenSettings: () => void;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

const PAGE_SIZE = 48;

const PATCHER_BADGE: Record<string, { bg: string; fg: string; label: string }> = {
  universal: { bg: 'var(--accent-emerald-soft)', fg: 'var(--accent-emerald-bright)', label: 'Universal Merged' },
  morphe: { bg: 'var(--accent-emerald-soft)', fg: 'var(--accent-emerald-bright)', label: 'Morphe' },
  revanced: { bg: 'var(--accent-plum-soft)', fg: 'var(--accent-plum)', label: 'ReVanced' },
  community: { bg: 'var(--accent-amber-soft)', fg: 'var(--accent-amber)', label: 'Community' },
};

function AppIcon({
  src,
  alt,
  fallback,
  isCompanion,
  accent,
  size = 'md',
}: {
  src?: string | null;
  alt: string;
  fallback: string;
  isCompanion?: boolean;
  accent?: string;
  size?: 'sm' | 'md';
}) {
  const [failed, setFailed] = useState(false);
  const dim = size === 'sm' ? 'w-10 h-10' : 'w-12 h-12';

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={alt}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`${dim} rounded-xl object-contain shrink-0 border`}
        style={{ background: 'var(--bg-raised)', borderColor: 'var(--border-subtle)', padding: '3px' }}
      />
    );
  }
  return (
    <div
      className={`${dim} rounded-xl flex items-center justify-center shrink-0 font-bold text-base`}
      style={{ background: 'var(--bg-raised)', color: accent || 'var(--accent-emerald-bright)' }}
    >
      {isCompanion ? <ShieldCheck className="w-5 h-5" /> : fallback.slice(0, 1).toUpperCase()}
    </div>
  );
}

type UnifiedItem =
  | { kind: 'manifest'; key: string; app: ManifestApp; catalogMeta?: FullCatalogApp }
  | { kind: 'catalog'; key: string; app: FullCatalogApp };

function slugifyId(name: string, pkg: string): string {
  const base = name && name !== pkg ? name : pkg.split('.').pop() || pkg;
  return base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom-app';
}

export function AppsStoreView({
  manifest,
  catalog,
  loadingCatalog,
  adbDevices,
  watchingDownloads,
  onToggleWatch,
  onBundleLoaded,
  onOpenMerger,
  onOpenSettings,
  onNotify,
}: AppsStoreViewProps) {
  const [category, setCategory] = useState('All');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'featured' | 'bundles' | 'popular' | 'patches' | 'updated' | 'name'>('featured');
  const [q, setQ] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selectedVariantByApp, setSelectedVariantByApp] = useState<Record<string, string>>({});
  const [copiedSha, setCopiedSha] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [downloadedPaths, setDownloadedPaths] = useState<Record<string, string>>({});
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [detailApp, setDetailApp] = useState<FullCatalogApp | null>(null);
  const [localBuilds, setLocalBuilds] = useState<LocalCustomBuild[]>([]);
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [batchInstalling, setBatchInstalling] = useState(false);

  const refreshLocalBuilds = () => {
    if (!window.smediaDesktop?.listLocalBuilds) return;
    window.smediaDesktop
      .listLocalBuilds()
      .then((list) => setLocalBuilds(Array.isArray(list) ? list : []))
      .catch(() => {});
  };

  useEffect(() => {
    refreshLocalBuilds();
  }, []);

  useEffect(() => {
    if (!window.smediaDesktop?.onDownloadProgress) return;
    return window.smediaDesktop.onDownloadProgress((ev) => {
      setDownloadProgress((prev) => ({ ...prev, [ev.id]: ev.percent }));
    });
  }, []);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [category, sourceFilter, sortBy, q]);

  const { allItems, readyEntries, categoryChips, featuredCount } = useMemo(() => {
    const manifestApps = manifest?.apps || [];
    const catalogApps = catalog?.apps || [];
    const catalogByPkg = new Map<string, FullCatalogApp>();
    for (const c of catalogApps) {
      catalogByPkg.set(c.p.toLowerCase(), c);
    }

    const seenPkgs = new Set<string>();
    const items: UnifiedItem[] = [];
    const ready: Array<{ app: ManifestApp; variant: ManifestVariant }> = [];

    for (const app of manifestApps) {
      seenPkgs.add(app.packageName.toLowerCase());
      const catalogMeta = catalogByPkg.get(app.packageName.toLowerCase());
      items.push({ kind: 'manifest', key: `m:${app.id}`, app, catalogMeta });
      for (const v of app.variants) {
        if (v.status === 'ready' && v.downloadUrl) {
          ready.push({ app, variant: v });
        }
      }
    }

    let featCount = 0;
    for (const c of catalogApps) {
      if (c.f) featCount += 1;
      if (seenPkgs.has(c.p.toLowerCase())) continue;
      items.push({ kind: 'catalog', key: `c:${c.p}`, app: c });
    }

    const catCounts = new Map<string, number>();
    for (const item of items) {
      const cat = item.kind === 'manifest' ? item.app.category : item.app.c;
      catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
    }
    const chips = Array.from(catCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    return {
      allItems: items,
      readyEntries: ready,
      categoryChips: chips,
      featuredCount: featCount,
    };
  }, [manifest, catalog]);

  const filteredItems = useMemo(() => {
    const term = q.trim().toLowerCase();

    const filtered = allItems.filter((item) => {
      if (category === 'CI Pipeline') {
        if (item.kind !== 'manifest') return false;
      } else if (category === 'Featured') {
        const isFeat = item.kind === 'manifest' ? Boolean(item.catalogMeta?.f) : Boolean(item.app.f);
        if (!isFeat) return false;
      } else if (category !== 'All') {
        const cat = item.kind === 'manifest' ? item.app.category : item.app.c;
        if (cat !== category) return false;
      }

      if (sourceFilter === 'ci' && item.kind !== 'manifest') return false;
      if (sourceFilter === 'community') {
        if (item.kind === 'manifest') {
          if (!item.app.variants.some((v) => v.patcher === 'community')) return false;
        } else if (!item.app.b.some((b) => !b.o)) return false;
      } else if (sourceFilter === 'universal' || sourceFilter === 'morphe' || sourceFilter === 'revanced') {
        if (item.kind === 'manifest') {
          if (!item.app.variants.some((v) => v.patcher === sourceFilter)) return false;
        } else if (sourceFilter === 'universal') {
          if (item.app.bc < 2) return false;
        } else {
          const targetRepo = sourceFilter === 'morphe' ? 'morpheapp/morphe-patches' : 'revanced/revanced-patches';
          if (!item.app.b.some((b) => b.r.toLowerCase() === targetRepo)) return false;
        }
      } else if (sourceFilter === 'official') {
        const hasOff =
          item.kind === 'manifest'
            ? item.app.variants.some((v) => v.patcher === 'morphe' || v.patcher === 'revanced' || v.patcher === 'universal')
            : item.app.b.some((b) => b.o === 1);
        if (!hasOff) return false;
      }

      if (term) {
        if (item.kind === 'manifest') {
          const hay = [
            item.app.name,
            item.app.packageName,
            item.app.patchedPackageName || '',
            item.app.category,
            item.app.description,
            ...(item.catalogMeta?.b.map((b) => b.r) || []),
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(term);
        }
        const hay = [
          item.app.n,
          item.app.p,
          item.app.sp,
          item.app.c,
          ...item.app.b.map((b) => `${b.r} ${b.n}`),
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(term);
      }
      return true;
    });

    const getName = (it: UnifiedItem) => (it.kind === 'manifest' ? it.app.name : it.app.n);
    const getBundles = (it: UnifiedItem) => (it.kind === 'manifest' ? it.catalogMeta?.bc || it.app.variants.length : it.app.bc);
    const getPatches = (it: UnifiedItem) => (it.kind === 'manifest' ? it.catalogMeta?.pc || 0 : it.app.pc);
    const getInstalls = (it: UnifiedItem) => (it.kind === 'manifest' ? it.catalogMeta?.ins || 0 : it.app.ins);
    const getUpdated = (it: UnifiedItem) => (it.kind === 'manifest' ? it.catalogMeta?.u || 0 : it.app.u);
    const getFeat = (it: UnifiedItem) => (it.kind === 'manifest' ? (it.catalogMeta?.f ? 1 : 0) : it.app.f ? 1 : 0);

    filtered.sort((a, b) => {
      if (sortBy === 'name') return getName(a).localeCompare(getName(b));
      if (sortBy === 'bundles') return getBundles(b) - getBundles(a) || getInstalls(b) - getInstalls(a);
      if (sortBy === 'popular') return getInstalls(b) - getInstalls(a) || getBundles(b) - getBundles(a);
      if (sortBy === 'patches') return getPatches(b) - getPatches(a) || getBundles(b) - getBundles(a);
      if (sortBy === 'updated') return getUpdated(b) - getUpdated(a) || getBundles(b) - getBundles(a);
      // Default: CI pipeline pinned first, then Featured, then bundle count, then installs
      const aRank = a.kind === 'manifest' ? 2 : getFeat(a);
      const bRank = b.kind === 'manifest' ? 2 : getFeat(b);
      if (bRank !== aRank) return bRank - aRank;
      return getBundles(b) - getBundles(a) || getInstalls(b) - getInstalls(a) || getName(a).localeCompare(getName(b));
    });

    return filtered;
  }, [allItems, category, sourceFilter, sortBy, q]);

  const visibleItems = filteredItems.slice(0, visibleCount);
  const remainingCount = Math.max(0, filteredItems.length - visibleItems.length);

  const getActiveVariant = (app: ManifestApp): ManifestVariant => {
    const chosenId = selectedVariantByApp[app.id];
    return (
      app.variants.find((v) => v.id === chosenId) ||
      app.variants.find((v) => v.patcher === sourceFilter) ||
      app.variants[0]
    );
  };

  const handleDownload = async (app: ManifestApp, variant: ManifestVariant) => {
    if (!variant.downloadUrl) return;
    if (window.smediaDesktop?.downloadApk) {
      const key = `${app.id}:${variant.id}`;
      setDownloadProgress((prev) => ({ ...prev, [key]: 1 }));
      try {
        const res = await window.smediaDesktop.downloadApk({
          id: key,
          url: variant.downloadUrl,
          fileName: variant.fileName || `sMedia-${app.id}-${variant.id}.apk`,
          expectedSha256: variant.sha256,
        });
        setDownloadedPaths((prev) => ({ ...prev, [key]: res.filePath }));
        setDownloadProgress((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        onNotify(
          res.shaVerified === false
            ? 'Downloaded, but SHA-256 mismatch detected!'
            : `Downloaded ${app.name} (${variant.label})`,
          res.shaVerified === false ? 'error' : 'ok'
        );
      } catch (err) {
        setDownloadProgress((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        onNotify(err instanceof Error ? err.message : 'Download failed', 'error');
      }
      return;
    }
    openExternalUrl(variant.downloadUrl);
  };

  const handleInstallAdb = async (key: string, filePath: string) => {
    const device = adbDevices.find((d) => d.state === 'device');
    if (!device || !window.smediaDesktop?.adbInstall) {
      onNotify('Connect an Android device with USB debugging enabled first.', 'error');
      return;
    }
    setInstallingKey(key);
    try {
      const res = await window.smediaDesktop.adbInstall({ serial: device.serial, filePath });
      onNotify(res.ok ? `Installed to ${device.model}` : `ADB error: ${res.output}`, res.ok ? 'ok' : 'error');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Install failed', 'error');
    } finally {
      setInstallingKey(null);
    }
  };

  const handleBatchDownloadAll = async () => {
    if (!window.smediaDesktop?.downloadApk || readyEntries.length === 0) return;
    setBatchDownloading(true);
    let okCount = 0;
    let failCount = 0;
    const queue = readyEntries.filter(({ app, variant }) => !downloadedPaths[`${app.id}:${variant.id}`]);
    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(3, Math.max(1, queue.length)) }, async () => {
      while (nextIdx < queue.length) {
        const { app, variant } = queue[nextIdx++];
        const key = `${app.id}:${variant.id}`;
        if (!variant.downloadUrl) continue;
        setDownloadProgress((prev) => ({ ...prev, [key]: 1 }));
        try {
          const res = await window.smediaDesktop!.downloadApk({
            id: key,
            url: variant.downloadUrl,
            fileName: variant.fileName || `sMedia-${app.id}-${variant.id}.apk`,
            expectedSha256: variant.sha256,
          });
          setDownloadedPaths((prev) => ({ ...prev, [key]: res.filePath }));
          if (res.shaVerified === false) failCount += 1;
          else okCount += 1;
        } catch {
          failCount += 1;
        } finally {
          setDownloadProgress((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }
    });
    await Promise.all(workers);
    setBatchDownloading(false);
    onNotify(
      `Parallel download complete: ${okCount} succeeded${failCount ? `, ${failCount} failed` : ''}.`,
      failCount > 0 ? 'error' : 'ok'
    );
  };

  const handleBatchInstallAdb = async () => {
    const device = adbDevices.find((d) => d.state === 'device');
    const paths = Object.values(downloadedPaths);
    if (!device || !window.smediaDesktop?.adbInstall || paths.length === 0) {
      onNotify('Download APKs and connect an ADB device first.', 'error');
      return;
    }
    setBatchInstalling(true);
    let okCount = 0;
    let failCount = 0;
    for (const fp of paths) {
      try {
        const res = await window.smediaDesktop.adbInstall({ serial: device.serial, filePath: fp });
        if (res.ok) okCount += 1;
        else failCount += 1;
      } catch {
        failCount += 1;
      }
    }
    setBatchInstalling(false);
    onNotify(
      `ADB batch install to ${device.model}: ${okCount} installed${failCount ? `, ${failCount} failed` : ''}.`,
      failCount > 0 ? 'error' : 'ok'
    );
  };

  const handleDeleteLocalBuild = async (item: LocalCustomBuild) => {
    if (!window.smediaDesktop?.deleteLocalBuild) return;
    const res = await window.smediaDesktop.deleteLocalBuild(item.filePath);
    if (res.ok) {
      onNotify(`Deleted ${item.fileName}`);
      refreshLocalBuilds();
    } else {
      onNotify(res.error || 'Could not delete file', 'error');
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      {/* Drag-and-Drop & Link Auto-Loader Bar */}
      <LinkAutoLoaderBar
        watchingDownloads={watchingDownloads}
        onToggleWatch={onToggleWatch}
        onBundleLoaded={onBundleLoaded}
        onNotify={onNotify}
      />

      {/* Ready to Download Now Strip */}
      <section className="smedia-surface rounded-2xl p-5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              {readyEntries.length > 0 ? 'Ready to download now' : 'Full patchable app catalog'}
            </h2>
            <p className="text-xs max-w-2xl leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {readyEntries.length} pre-built APKs are hosted ready right now ({(manifest?.customBuilds?.length || 0) > 0 ? `plus ${manifest?.customBuilds?.length} custom build(s), ` : ''}v2/v3 signed with a persistent sMedia key for clean updates). Every other app across all {allItems.length.toLocaleString()} titles can be customized and built on demand in 1 click (locally in sMedia Desktop with zero token, or via GitHub Actions).
            </p>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Note: GitHub Release limits prevent pre-storing all {allItems.length.toLocaleString()} APKs (~300+ GB), so popular apps stay pre-built while every remaining app builds on demand. Consistent v2/v3 signing prevents corrupted-APK errors; Play Protect may still display an informational notice on modified third-party apps.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <span
              className="text-xs px-3 py-1.5 rounded-xl font-medium tabular-nums"
              style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)' }}
            >
              {readyEntries.length} pre-built · {(manifest?.customBuilds?.length || 0) > 0 ? `${manifest?.customBuilds?.length} custom · ` : ''}{allItems.length.toLocaleString()} buildable
            </span>
            {manifest?.signing?.signerSha256 && (
              <span
                className="text-[11px] font-mono px-2.5 py-1.5 rounded-xl"
                style={{ background: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald-bright)' }}
                title={`Persistent signer SHA-256: ${manifest.signing.signerSha256}`}
              >
                {manifest.signing.scheme.toUpperCase()} Signed · {manifest.signing.signerSha256.slice(0, 8)}
              </span>
            )}
            {window.smediaDesktop?.isDesktop && readyEntries.length > 0 && (
              <button
                onClick={() => void handleBatchDownloadAll()}
                disabled={batchDownloading}
                className="smedia-btn-primary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {batchDownloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                {batchDownloading ? 'Downloading (3x)...' : 'Download All Ready'}
              </button>
            )}
            {window.smediaDesktop?.isDesktop && Object.keys(downloadedPaths).length > 0 && adbDevices.length > 0 && (
              <button
                onClick={() => void handleBatchInstallAdb()}
                disabled={batchInstalling}
                className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {batchInstalling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Smartphone className="w-3.5 h-3.5" />}
                Install Downloaded ({Object.keys(downloadedPaths).length})
              </button>
            )}
            <button onClick={onOpenSettings} className="smedia-btn-secondary px-3 py-1.5 text-xs cursor-pointer">
              Connect GitHub repo
            </button>
          </div>
        </div>

        {((manifest?.customBuilds?.length || 0) > 0 || readyEntries.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-1">
            {(manifest?.customBuilds || []).map((cb) => (
              <div
                key={`cb:${cb.fileName}`}
                className="smedia-raised rounded-xl p-3 flex items-center justify-between gap-3 border"
                style={{ borderColor: 'var(--accent-amber)' }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <AppIcon alt={cb.name} fallback={cb.name} size="sm" accent="var(--accent-amber)" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {cb.name} <span className="text-[10px] font-normal" style={{ color: 'var(--accent-amber)' }}>Custom</span>
                    </div>
                    <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                      v{cb.version.replace(/^v/, '')} · {formatBytes(cb.fileSize)}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => openExternalUrl(cb.downloadUrl)}
                  className="smedia-btn-primary px-2.5 py-1.5 text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Download className="w-3 h-3" /> APK
                </button>
              </div>
            ))}
            {readyEntries.map(({ app, variant }) => {
              const key = `${app.id}:${variant.id}`;
              const pct = downloadProgress[key];
              return (
                <div
                  key={key}
                  className="smedia-raised rounded-xl p-3 flex items-center justify-between gap-3 border"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <AppIcon
                      src={app.iconUrl}
                      alt={app.name}
                      fallback={app.name}
                      isCompanion={app.category === 'Companions'}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {app.name}
                      </div>
                      <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                        v{variant.version.replace(/^v/, '')} · {formatBytes(variant.fileSize)}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => handleDownload(app, variant)}
                    disabled={pct !== undefined}
                    className="smedia-btn-primary px-2.5 py-1.5 text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    {pct !== undefined ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                    {pct !== undefined ? `${pct}%` : 'APK'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Desktop Local Custom Builds Library */}
      {window.smediaDesktop?.isDesktop && localBuilds.length > 0 && (
        <section className="smedia-surface rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              My Local Custom Builds ({localBuilds.length})
            </div>
            <button
              onClick={refreshLocalBuilds}
              className="smedia-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" /> Refresh
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {localBuilds.map((lb) => (
              <div
                key={lb.filePath}
                className="smedia-raised rounded-xl p-3 border space-y-2"
                style={{ borderColor: lb.sideBySide ? 'var(--accent-emerald)' : 'var(--border-subtle)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {lb.appLabel || lb.appName}
                    </span>
                    {lb.sideBySide && (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                        style={{ background: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald-bright)' }}
                      >
                        Side-by-side
                      </span>
                    )}
                    {lb.signatureVerified && (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                        style={{ background: 'var(--bg-surface)', color: 'var(--accent-emerald-bright)' }}
                      >
                        {lb.v2Signed && lb.v3Signed ? 'v2/v3' : lb.v3Signed ? 'v3' : 'v2'}
                      </span>
                    )}
                  </div>
                  <div className="text-[10.5px] font-mono truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {lb.packageName || lb.fileName} · v{lb.version} · {formatBytes(lb.fileSize)}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    onClick={() => handleInstallAdb(`local:${lb.fileName}`, lb.filePath)}
                    disabled={installingKey === `local:${lb.fileName}` || adbDevices.length === 0}
                    className="smedia-btn-primary px-2 py-1 text-[10.5px] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Smartphone className="w-3 h-3" /> ADB Install
                  </button>
                  <button
                    onClick={() => window.smediaDesktop?.revealFile(lb.filePath)}
                    className="smedia-btn-secondary px-2 py-1 text-[10.5px] flex items-center gap-1 cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3" /> Reveal
                  </button>
                  <button
                    onClick={() => void handleDeleteLocalBuild(lb)}
                    className="smedia-btn-secondary p-1 ml-auto cursor-pointer"
                    title="Delete local APK"
                  >
                    <Trash2 className="w-3 h-3" style={{ color: 'var(--accent-danger)' }} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Search & Sort Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 lg:max-w-md">
          <Search
            className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--text-muted)' }}
          />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search all ${allItems.length.toLocaleString()} apps, packages, or patch repos...`}
            className="smedia-input w-full pl-9 pr-8 py-2 text-xs"
          />
          {q && (
            <button
              onClick={() => setQ('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="smedia-input px-3 py-2 text-xs"
          >
            <option value="all">All sources</option>
            <option value="ci">CI Pipeline ({manifest?.apps.length ?? 0})</option>
            <option value="official">Official Morphe</option>
            <option value="universal">Multi-bundle mergeable</option>
            <option value="morphe">Morphe</option>
            <option value="community">Community .mpp</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="smedia-input px-3 py-2 text-xs"
          >
            <option value="featured">Sort: CI &amp; Featured</option>
            <option value="bundles">Sort: Most Bundles</option>
            <option value="popular">Sort: Most Popular</option>
            <option value="patches">Sort: Most Patches</option>
            <option value="updated">Sort: Recently Updated</option>
            <option value="name">Sort: A–Z</option>
          </select>
        </div>
      </div>

      {/* Category Chips (All 15+ categories with counts) */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {[
          { name: 'All', count: allItems.length },
          { name: 'CI Pipeline', count: manifest?.apps.length ?? 0 },
          ...(featuredCount > 0 ? [{ name: 'Featured', count: featuredCount }] : []),
          ...categoryChips,
        ].map(({ name, count }) => {
          const active = category === name;
          return (
            <button
              key={name}
              onClick={() => setCategory(name)}
              className="px-2.5 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer border inline-flex items-center gap-1.5"
              style={{
                background: active ? 'var(--accent-emerald-soft)' : 'var(--bg-surface)',
                borderColor: active ? 'var(--accent-emerald)' : 'var(--border-subtle)',
                color: active ? 'var(--accent-emerald-bright)' : 'var(--text-secondary)',
              }}
            >
              <span>{name}</span>
              <span className="text-[10px] tabular-nums opacity-75">{count.toLocaleString()}</span>
            </button>
          );
        })}
      </div>

      {/* Result Summary */}
      <div className="flex items-center justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
        <span className="tabular-nums">
          Showing {visibleItems.length.toLocaleString()} of {filteredItems.length.toLocaleString()} apps
          {loadingCatalog && !catalog ? ' (loading full catalog...)' : ''}
        </span>
        {(category !== 'All' || sourceFilter !== 'all' || q) && (
          <button
            onClick={() => {
              setCategory('All');
              setSourceFilter('all');
              setQ('');
            }}
            className="text-xs underline cursor-pointer"
            style={{ color: 'var(--accent-emerald-bright)' }}
          >
            Reset filters
          </button>
        )}
      </div>

      {/* Unified App Cards Grid */}
      {loadingCatalog && !catalog && allItems.length <= 12 && (
        <div className="py-6 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
          <Loader2 className="w-4 h-4 animate-spin" /> Loading full 2,570+ app catalog...
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="smedia-surface rounded-2xl p-10 text-center space-y-2">
          <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            No apps matched your filter
          </div>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Try clearing your search term or switching back to All categories.
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {visibleItems.map((item) => {
            if (item.kind === 'manifest') {
              const app = item.app;
              const variant = getActiveVariant(app);
              const badge = PATCHER_BADGE[variant.patcher] || PATCHER_BADGE.morphe;
              const key = `${app.id}:${variant.id}`;
              const pct = downloadProgress[key];
              const localPath = downloadedPaths[key];
              const isReady = variant.status === 'ready' && Boolean(variant.downloadUrl);

              return (
                <div
                  key={item.key}
                  className="smedia-surface rounded-2xl p-5 flex flex-col justify-between gap-4 border"
                  style={{ borderColor: isReady ? 'var(--accent-emerald)' : 'var(--border-subtle)' }}
                >
                  <div className="space-y-3">
                    <div className="flex items-start gap-3">
                      <AppIcon
                        src={app.iconUrl || item.catalogMeta?.i}
                        alt={app.name}
                        fallback={app.name}
                        isCompanion={app.category === 'Companions'}
                        accent={badge.fg}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {app.name}
                          </span>
                          <span
                            className="text-[10px] px-2 py-0.5 rounded-md font-semibold"
                            style={{ background: 'var(--bg-raised)', color: 'var(--accent-emerald-bright)' }}
                          >
                            CI Pipeline
                          </span>
                          <span
                            className="text-[11px] px-2 py-0.5 rounded-md font-medium"
                            style={{ background: 'var(--bg-raised)', color: 'var(--text-muted)' }}
                          >
                            {app.category}
                          </span>
                          {isReady && (
                            <span
                              className="text-[11px] px-2 py-0.5 rounded-md font-medium flex items-center gap-1"
                              style={{ background: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald-bright)' }}
                            >
                              <CheckCircle2 className="w-3 h-3" /> Ready
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {app.packageName}
                        </div>
                        {app.sideBySide && app.patchedPackageName && app.patchedPackageName !== app.packageName ? (
                          <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--accent-emerald-bright)' }}>
                            Side-by-side: {app.patchedPackageName}
                          </div>
                        ) : app.category !== 'Companions' && isReady && !app.sideBySide ? (
                          <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--accent-amber)' }}>
                            Replaces original ({app.packageName}) — uninstall stock first
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      {app.description}
                    </p>

                    {app.variants.length > 1 && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {app.variants.map((v) => {
                          const active = v.id === variant.id;
                          return (
                            <button
                              key={v.id}
                              onClick={() => setSelectedVariantByApp((prev) => ({ ...prev, [app.id]: v.id }))}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer transition-colors"
                              style={{
                                background: active ? badge.bg : 'var(--bg-raised)',
                                borderColor: active ? badge.fg : 'var(--border-subtle)',
                                color: active ? badge.fg : 'var(--text-secondary)',
                              }}
                            >
                              {v.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5">
                      {variant.features.map((f) => (
                        <span
                          key={f}
                          className="text-[11px] px-2 py-0.5 rounded-md"
                          style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)' }}
                        >
                          {f}
                        </span>
                      ))}
                    </div>

                    <div className="flex items-center gap-3 text-[11px] flex-wrap" style={{ color: 'var(--text-muted)' }}>
                      <span style={{ color: badge.fg, fontWeight: 600 }}>{badge.label}</span>
                      <span className="font-mono">v{variant.version.replace(/^v/, '')}</span>
                      {variant.abis && variant.abis.length > 0 && (
                        <span className="font-mono px-1.5 py-0.5 rounded" style={{ background: 'var(--bg-raised)', color: variant.abis.includes('arm64-v8a') ? 'var(--accent-emerald-bright)' : 'var(--accent-amber)' }}>
                          {variant.abis.join(', ')}
                        </span>
                      )}
                      {variant.signatureVerified && (
                        <span
                          style={{ color: 'var(--accent-emerald-bright)' }}
                          title={variant.signerSha256 ? `Persistent signer SHA-256: ${variant.signerSha256}` : 'Verified signature'}
                        >
                          ✓ {variant.v2Signed && variant.v3Signed ? 'v2/v3 Signed' : variant.v3Signed ? 'v3 Signed' : variant.v2Signed ? 'v2 Signed' : 'Signed'}
                        </span>
                      )}
                      {item.catalogMeta && <span>{item.catalogMeta.bc} community bundles</span>}
                      {variant.fileSize > 0 && <span>{formatBytes(variant.fileSize)}</span>}
                      {variant.builtAt && <span>{formatRelativeTime(variant.builtAt)}</span>}
                      {variant.sha256 && (
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(variant.sha256!);
                            setCopiedSha(key);
                            setTimeout(() => setCopiedSha(null), 1400);
                          }}
                          className="inline-flex items-center gap-1 font-mono cursor-pointer hover:underline"
                          style={{ color: 'var(--text-secondary)' }}
                          title={variant.sha256}
                        >
                          {copiedSha === key ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          {variant.sha256.slice(0, 8)}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    {isReady ? (
                      <>
                        <button
                          onClick={() => handleDownload(app, variant)}
                          disabled={pct !== undefined}
                          className="smedia-btn-primary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          {pct !== undefined ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          {pct !== undefined ? `Downloading ${pct}%` : 'Download APK'}
                        </button>
                        {window.smediaDesktop?.isDesktop && localPath && (
                          <button
                            onClick={() => handleInstallAdb(key, localPath)}
                            disabled={installingKey === key || adbDevices.length === 0}
                            className="smedia-btn-secondary px-3 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                          >
                            {installingKey === key ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Smartphone className="w-3.5 h-3.5" />
                            )}
                            Install via ADB
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => openExternalUrl(app.apkMirrorUrl)}
                          className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> APKMirror
                        </button>
                        <button
                          onClick={() => openExternalUrl(app.apkPureUrl)}
                          className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> APKPure
                        </button>
                        <span className="text-[11px]" style={{ color: 'var(--accent-amber)' }}>
                          CI auto-build pending
                        </span>
                      </>
                    )}

                    {item.catalogMeta && (
                      <button
                        onClick={() => setDetailApp(item.catalogMeta!)}
                        className="smedia-btn-secondary px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <Layers className="w-3 h-3" /> {item.catalogMeta.bc} bundles
                      </button>
                    )}

                    {app.category !== 'Companions' && (
                      <button
                        onClick={() =>
                          onOpenMerger({
                            appId: app.id,
                            appName: app.name,
                            packageName: app.packageName,
                            category: app.category,
                            iconUrl: app.iconUrl || item.catalogMeta?.i || null,
                            recommendedVersion: variant.version || app.recommendedVersion || 'latest',
                            patchedPackageName:
                              app.patchedPackageName && app.patchedPackageName !== app.packageName
                                ? app.patchedPackageName
                                : toSMediaPackageName(app.id || app.name),
                            sideBySide: true,
                            features: variant.features,
                            bundles: variant.bundles.map((b) => b.split('@')[0]),
                          })
                        }
                        className="smedia-btn-secondary px-3 py-1.5 text-xs ml-auto flex items-center gap-1.5 cursor-pointer"
                      >
                        <Combine className="w-3.5 h-3.5" /> Customize &amp; build
                      </button>
                    )}
                  </div>
                </div>
              );
            }

            // Full catalog app card
            const c = item.app;
            const installsLabel = formatCompactCount(c.ins);
            return (
              <div
                key={item.key}
                className="smedia-surface smedia-card rounded-2xl p-5 flex flex-col justify-between gap-3.5 transition-colors"
              >
                <div className="space-y-3">
                  <div className="flex items-start gap-3">
                    <AppIcon src={c.i} alt={c.n} fallback={c.n} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          onClick={() => setDetailApp(c)}
                          className="text-base font-semibold text-left hover:underline cursor-pointer truncate max-w-full"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {c.n}
                        </button>
                        {c.f === 1 && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold inline-flex items-center gap-0.5"
                            style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}
                          >
                            <Sparkles className="w-2.5 h-2.5" /> Featured
                          </span>
                        )}
                        <span
                          className="text-[11px] px-2 py-0.5 rounded-md font-medium"
                          style={{ background: 'var(--bg-raised)', color: 'var(--text-muted)' }}
                        >
                          {c.c}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {c.p}
                      </div>
                      <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--accent-emerald-bright)' }}>
                        Side-by-side: {c.sp}
                      </div>
                    </div>
                  </div>

                  {/* Top compatible bundles */}
                  <div className="flex flex-wrap gap-1.5">
                    {c.b.slice(0, 3).map((b) => (
                      <span
                        key={b.r}
                        className="text-[11px] px-2 py-0.5 rounded-md inline-flex items-center gap-1"
                        style={{
                          background: b.o ? 'var(--accent-emerald-soft)' : 'var(--bg-raised)',
                          color: b.o ? 'var(--accent-emerald-bright)' : 'var(--text-secondary)',
                        }}
                      >
                        {b.n}
                        {b.pc > 0 && <span className="opacity-70">({b.pc})</span>}
                      </span>
                    ))}
                    {c.bc > 3 && (
                      <button
                        onClick={() => setDetailApp(c)}
                        className="text-[11px] px-2 py-0.5 rounded-md cursor-pointer"
                        style={{ background: 'var(--bg-raised)', color: 'var(--text-muted)' }}
                      >
                        +{c.bc - 3} more
                      </button>
                    )}
                  </div>

                  {/* Metadata */}
                  <div className="flex items-center gap-3 text-[11px] flex-wrap tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                      {c.bc} {c.bc === 1 ? 'bundle' : 'bundles'}
                    </span>
                    <span>{c.pc.toLocaleString()} patches</span>
                    {c.v && <span className="font-mono">v{c.v.replace(/^v/, '')}</span>}
                    {installsLabel && <span>{installsLabel} installs</span>}
                    {c.u > 0 && <span>{formatRelativeTime(c.u)}</span>}
                  </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-2 flex-wrap pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <button
                    onClick={() => openExternalUrl(buildApkMirrorUrl(c.p))}
                    className="smedia-btn-secondary px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" /> APKMirror
                  </button>
                  <button
                    onClick={() => openExternalUrl(buildApkPureUrl(c.p))}
                    className="smedia-btn-secondary px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" /> APKPure
                  </button>
                  <button
                    onClick={() => setDetailApp(c)}
                    className="smedia-btn-secondary px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Layers className="w-3 h-3" /> Details
                  </button>
                  <button
                    onClick={() =>
                      onOpenMerger({
                        appId: slugifyId(c.n, c.p),
                        appName: c.n,
                        packageName: c.p,
                        category: c.c,
                        iconUrl: c.i || null,
                        recommendedVersion: c.v || 'latest',
                        patchedPackageName: c.sp || null,
                        sideBySide: true,
                        bundles: c.b
                          .filter((b) => b.r.toLowerCase() !== 'revanced/revanced-patches')
                          .slice(0, 3)
                          .map((b) => b.r),
                      })
                    }
                    className="smedia-btn-primary px-3 py-1.5 text-xs ml-auto flex items-center gap-1.5 cursor-pointer"
                  >
                    <Combine className="w-3.5 h-3.5" /> Build &amp; Download
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Load More Pagination */}
      {remainingCount > 0 && (
        <div className="pt-2 pb-6 flex justify-center">
          <button
            onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
            className="smedia-btn-secondary px-6 py-2.5 text-xs font-semibold cursor-pointer tabular-nums"
          >
            Load more ({remainingCount.toLocaleString()} remaining)
          </button>
        </div>
      )}

      {/* App Detail Drawer */}
      {detailApp && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          style={{ background: 'rgba(13, 17, 16, 0.72)', backdropFilter: 'blur(3px)' }}
          onClick={() => setDetailApp(null)}
        >
          <div
            className="w-full max-w-lg h-full overflow-y-auto border-l p-6 space-y-5 flex flex-col"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <AppIcon src={detailApp.i} alt={detailApp.n} fallback={detailApp.n} />
                <div className="min-w-0">
                  <h3 className="text-lg font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                    {detailApp.n}
                  </h3>
                  <div className="text-xs font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                    {detailApp.p}
                  </div>
                  <div className="text-xs font-mono truncate mt-0.5" style={{ color: 'var(--accent-emerald-bright)' }}>
                    Side-by-side: {detailApp.sp}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setDetailApp(null)}
                className="smedia-btn-secondary p-2 cursor-pointer"
                aria-label="Close details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              <span className="px-2.5 py-1 rounded-lg" style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)' }}>
                {detailApp.c}
              </span>
              <span className="px-2.5 py-1 rounded-lg tabular-nums" style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)' }}>
                {detailApp.bc} patch bundles
              </span>
              <span className="px-2.5 py-1 rounded-lg tabular-nums" style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)' }}>
                {detailApp.pc.toLocaleString()} total patches
              </span>
              {detailApp.ins > 0 && (
                <span className="px-2.5 py-1 rounded-lg tabular-nums" style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)' }}>
                  {formatCompactCount(detailApp.ins)} installs
                </span>
              )}
            </div>

            {detailApp.vs && detailApp.vs.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Compatible stock versions
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {detailApp.vs.map((v) => (
                    <span
                      key={v}
                      className="text-[11px] font-mono px-2 py-0.5 rounded-md"
                      style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)' }}
                    >
                      v{v.replace(/^v/, '')}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                Top compatible patch bundles
              </div>
              <div className="space-y-2">
                {detailApp.b.map((b) => (
                  <div
                    key={b.r}
                    className="smedia-raised rounded-xl p-3 flex items-center justify-between gap-2 border"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {b.n}
                        </span>
                        {b.o === 1 && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ background: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald-bright)' }}
                          >
                            Official
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                        {b.r} · {b.pc} patches · {formatCompactCount(b.s) || b.s} stars
                      </div>
                    </div>
                    <button
                      onClick={() => openExternalUrl(`https://github.com/${b.r}`)}
                      className="smedia-btn-secondary p-1.5 cursor-pointer shrink-0"
                      title="Open GitHub repository"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-3 mt-auto border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                onClick={() => {
                  const target = detailApp;
                  setDetailApp(null);
                  onOpenMerger({
                    appId: slugifyId(target.n, target.p),
                    appName: target.n,
                    packageName: target.p,
                    category: target.c,
                    iconUrl: target.i || null,
                    recommendedVersion: target.v || 'latest',
                    patchedPackageName: target.sp || null,
                    sideBySide: true,
                    bundles: target.b
                      .filter((b) => b.r.toLowerCase() !== 'revanced/revanced-patches')
                      .slice(0, 3)
                      .map((b) => b.r),
                  });
                }}
                className="smedia-btn-primary w-full py-2.5 text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <Combine className="w-4 h-4" /> Merge All Top Bundles in Pipeline
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => openExternalUrl(buildApkMirrorUrl(detailApp.p))}
                  className="smedia-btn-secondary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> APKMirror
                </button>
                <button
                  onClick={() => openExternalUrl(buildApkPureUrl(detailApp.p))}
                  className="smedia-btn-secondary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> APKPure
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
