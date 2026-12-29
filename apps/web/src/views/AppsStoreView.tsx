import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Combine,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Search,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { LinkAutoLoaderBar } from '../components/LinkAutoLoaderBar';
import type { InspectedBundle } from '../services/bundleInspector';
import { formatBytes, formatRelativeTime, openExternalUrl } from '../services/feed';
import type {
  AdbDevice,
  ManifestApp,
  ManifestVariant,
  MergerPrefill,
  SMediaManifest,
} from '../types';

interface AppsStoreViewProps {
  manifest: SMediaManifest | null;
  adbDevices: AdbDevice[];
  watchingDownloads: boolean;
  onToggleWatch: () => void;
  onBundleLoaded: (bundle: InspectedBundle) => void;
  onOpenMerger: (prefill: MergerPrefill) => void;
  onOpenSettings: () => void;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

const PATCHER_BADGE: Record<string, { bg: string; fg: string; label: string }> = {
  universal: { bg: 'var(--accent-emerald-soft)', fg: 'var(--accent-emerald-bright)', label: 'Universal Merged' },
  morphe: { bg: 'var(--accent-emerald-soft)', fg: 'var(--accent-emerald-bright)', label: 'Morphe' },
  revanced: { bg: 'var(--accent-plum-soft)', fg: 'var(--accent-plum)', label: 'ReVanced' },
  community: { bg: 'var(--accent-amber-soft)', fg: 'var(--accent-amber)', label: 'Community' },
};

export function AppsStoreView({
  manifest,
  adbDevices,
  watchingDownloads,
  onToggleWatch,
  onBundleLoaded,
  onOpenMerger,
  onOpenSettings,
  onNotify,
}: AppsStoreViewProps) {
  const [category, setCategory] = useState('All');
  const [patcherFilter, setPatcherFilter] = useState('all');
  const [q, setQ] = useState('');
  const [selectedVariantByApp, setSelectedVariantByApp] = useState<Record<string, string>>({});
  const [copiedSha, setCopiedSha] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [downloadedPaths, setDownloadedPaths] = useState<Record<string, string>>({});
  const [installingKey, setInstallingKey] = useState<string | null>(null);

  useEffect(() => {
    if (!window.smediaDesktop?.onDownloadProgress) return;
    return window.smediaDesktop.onDownloadProgress((ev) => {
      setDownloadProgress((prev) => ({ ...prev, [ev.id]: ev.percent }));
    });
  }, []);

  const categories = ['All', ...(manifest?.categories || ['Video', 'Music', 'Social', 'Productivity', 'Companions'])];

  const filteredApps = (manifest?.apps || []).filter((app) => {
    if (category !== 'All' && app.category !== category) return false;
    if (patcherFilter !== 'all' && !app.variants.some((v) => v.patcher === patcherFilter)) return false;
    if (q.trim()) {
      const term = q.trim().toLowerCase();
      return (
        app.name.toLowerCase().includes(term) ||
        app.packageName.toLowerCase().includes(term) ||
        app.description.toLowerCase().includes(term)
      );
    }
    return true;
  });

  const getActiveVariant = (app: ManifestApp): ManifestVariant => {
    const chosenId = selectedVariantByApp[app.id];
    return (
      app.variants.find((v) => v.id === chosenId) ||
      app.variants.find((v) => v.patcher === patcherFilter) ||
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

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      {/* Drag-and-Drop & Link Auto-Loader Bar */}
      <LinkAutoLoaderBar
        watchingDownloads={watchingDownloads}
        onToggleWatch={onToggleWatch}
        onBundleLoaded={onBundleLoaded}
        onNotify={onNotify}
      />

      {/* Compact Store Summary Strip */}
      <section className="smedia-surface rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
            Ready-built APKs from GitHub Releases
          </h2>
          <p className="text-xs max-w-2xl leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Every release below is produced automatically by your GitHub Actions pipelines whenever Morphe, ReVanced, or community patchers publish an update — zero local server required.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <span
            className="text-xs px-3 py-1.5 rounded-xl font-medium"
            style={{ background: 'var(--bg-raised)', color: 'var(--text-secondary)' }}
          >
            {manifest?.apps.length ?? 0} apps ·{' '}
            {(manifest?.apps || []).reduce((s, a) => s + a.variants.filter((v) => v.status === 'ready').length, 0)} ready APKs
          </span>
          <button
            onClick={onOpenSettings}
            className="smedia-btn-secondary px-3 py-1.5 text-xs cursor-pointer"
          >
            Connect GitHub repo
          </button>
        </div>
      </section>

      {/* Filters Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {categories.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                onClick={() => setCategory(cat)}
                className="px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer border"
                style={{
                  background: active ? 'var(--accent-emerald-soft)' : 'var(--bg-surface)',
                  borderColor: active ? 'var(--accent-emerald)' : 'var(--border-subtle)',
                  color: active ? 'var(--accent-emerald-bright)' : 'var(--text-secondary)',
                }}
              >
                {cat}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <select
            value={patcherFilter}
            onChange={(e) => setPatcherFilter(e.target.value)}
            className="smedia-input px-3 py-2 text-xs"
          >
            <option value="all">All patchers</option>
            <option value="universal">Universal Merged</option>
            <option value="morphe">Morphe Official</option>
            <option value="revanced">ReVanced Official</option>
          </select>
          <div className="relative flex-1 lg:w-64">
            <Search
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search apps or packages..."
              className="smedia-input w-full pl-9 pr-3 py-2 text-xs"
            />
          </div>
        </div>
      </div>

      {/* App Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filteredApps.map((app) => {
          const variant = getActiveVariant(app);
          const badge = PATCHER_BADGE[variant.patcher] || PATCHER_BADGE.morphe;
          const key = `${app.id}:${variant.id}`;
          const pct = downloadProgress[key];
          const localPath = downloadedPaths[key];
          const isReady = variant.status === 'ready' && Boolean(variant.downloadUrl);

          return (
            <div key={app.id} className="smedia-surface rounded-2xl p-5 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                {/* Header */}
                <div className="flex items-start gap-3">
                  {app.iconUrl ? (
                    <img
                      src={app.iconUrl}
                      alt={app.name}
                      loading="lazy"
                      className="w-12 h-12 rounded-xl object-contain shrink-0 border"
                      style={{ background: 'var(--bg-raised)', borderColor: 'var(--border-subtle)', padding: '3px' }}
                    />
                  ) : (
                    <div
                      className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0 font-bold text-base"
                      style={{ background: 'var(--bg-raised)', color: badge.fg }}
                    >
                      {app.category === 'Companions' ? <ShieldCheck className="w-6 h-6" /> : app.name.slice(0, 1)}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {app.name}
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
                    {app.sideBySide && app.patchedPackageName && app.patchedPackageName !== app.packageName && (
                      <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--accent-emerald-bright)' }}>
                        Side-by-side: {app.patchedPackageName}
                      </div>
                    )}
                  </div>
                </div>

                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {app.description}
                </p>

                {/* Variant Switcher Pills */}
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

                {/* Merged Features */}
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

                {/* Metadata row */}
                <div className="flex items-center gap-3 text-[11px] flex-wrap" style={{ color: 'var(--text-muted)' }}>
                  <span style={{ color: badge.fg, fontWeight: 600 }}>{badge.label}</span>
                  <span className="font-mono">v{variant.version.replace(/^v/, '')}</span>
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

              {/* Actions */}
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
                      Awaiting stock APK in CI release
                    </span>
                  </>
                )}

                {app.category !== 'Companions' && (
                  <button
                    onClick={() =>
                      onOpenMerger({
                        appId: app.id,
                        appName: app.name,
                        packageName: app.packageName,
                        category: app.category,
                        bundles: variant.bundles.map((b) => b.split('@')[0]),
                      })
                    }
                    className="smedia-btn-secondary px-3 py-1.5 text-xs ml-auto flex items-center gap-1.5 cursor-pointer"
                  >
                    <Combine className="w-3.5 h-3.5" /> Customize merge
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
