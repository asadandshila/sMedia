import { useState } from 'react';
import { Combine, ExternalLink, Loader2, RefreshCw, Search, Star } from 'lucide-react';
import { formatRelativeTime, openExternalUrl } from '../services/feed';
import type { CommunityBundle, MergerPrefill, SMediaManifest } from '../types';

interface PatchersViewProps {
  manifest: SMediaManifest | null;
  bundles: CommunityBundle[];
  loadingBundles: boolean;
  onRefreshBundles: () => void;
  onAddToMerger: (prefill: MergerPrefill) => void;
}

const BUNDLE_PAGE_SIZE = 60;

export function PatchersView({
  manifest,
  bundles,
  loadingBundles,
  onRefreshBundles,
  onAddToMerger,
}: PatchersViewProps) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'stars' | 'patches' | 'updated'>('stars');
  const [visibleCount, setVisibleCount] = useState(BUNDLE_PAGE_SIZE);

  const matching = bundles
    .filter((b) => {
      if (!q.trim()) return true;
      const term = q.trim().toLowerCase();
      return (
        b.name.toLowerCase().includes(term) ||
        b.repo.toLowerCase().includes(term) ||
        b.description.toLowerCase().includes(term) ||
        b.targetApps.some((a) => a.toLowerCase().includes(term))
      );
    })
    .sort((a, b) => {
      if (a.isOfficial && !b.isOfficial) return -1;
      if (!a.isOfficial && b.isOfficial) return 1;
      if (sort === 'patches') return b.patchCount - a.patchCount;
      if (sort === 'updated') return b.updatedAt - a.updatedAt;
      return b.stars - a.stars;
    });

  const filtered = matching.slice(0, visibleCount);
  const remaining = Math.max(0, matching.length - filtered.length);

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Core Patcher Engines */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
          Tracked patcher engines
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {(manifest?.patchers || []).map((p) => {
            const color =
              p.accent === 'plum'
                ? 'var(--accent-plum)'
                : p.accent === 'amber'
                  ? 'var(--accent-amber)'
                  : 'var(--accent-emerald-bright)';
            return (
              <div key={p.id} className="smedia-surface rounded-2xl p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {p.name}
                    </span>
                    {p.latestVersion && (
                      <span className="text-[11px] font-mono" style={{ color }}>
                        {p.latestVersion}
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {p.description}
                  </p>
                </div>
                <div className="flex items-center justify-between pt-2 border-t text-[11px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <span className="font-mono truncate">{p.cliVersion ? `CLI ${p.cliVersion}` : p.repo}</span>
                  <button
                    onClick={() => openExternalUrl(p.repo.startsWith('http') ? p.repo : `https://github.com/${p.repo}`)}
                    className="smedia-btn-secondary p-1.5 cursor-pointer"
                    title="Open repository"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Community Patch Bundles */}
      <section className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              Community &amp; official patch bundles ({bundles.length})
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Live index from morphe-patches.software. Add any bundle straight into a Universal Merged GitHub Actions recipe.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1 md:w-64">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--text-muted)' }} />
              <input
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setVisibleCount(BUNDLE_PAGE_SIZE);
                }}
                placeholder="Search bundles, repos, apps..."
                className="smedia-input w-full pl-9 pr-3 py-2 text-xs"
              />
            </div>
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as 'stars' | 'patches' | 'updated');
                setVisibleCount(BUNDLE_PAGE_SIZE);
              }}
              className="smedia-input px-3 py-2 text-xs"
            >
              <option value="stars">Most starred</option>
              <option value="patches">Most patches</option>
              <option value="updated">Recently updated</option>
            </select>
            <button
              onClick={onRefreshBundles}
              disabled={loadingBundles}
              className="smedia-btn-secondary p-2 cursor-pointer"
              title="Refresh bundles"
            >
              <RefreshCw className={`w-4 h-4 ${loadingBundles ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {loadingBundles && bundles.length === 0 ? (
          <div className="py-16 flex items-center justify-center gap-2 text-sm" style={{ color: 'var(--text-muted)' }}>
            <Loader2 className="w-4 h-4 animate-spin" /> Loading community patch bundles...
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {filtered.map((b) => (
              <div key={b.repo} className="smedia-surface rounded-2xl p-4 flex flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="flex items-start gap-2.5">
                    {b.bundleIconUrl || b.avatarUrl ? (
                      <img
                        src={b.bundleIconUrl || b.avatarUrl}
                        alt={b.name}
                        loading="lazy"
                        className="w-9 h-9 rounded-lg object-cover shrink-0 border"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      />
                    ) : (
                      <div
                        className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 font-bold text-xs"
                        style={{ background: 'var(--bg-raised)', color: 'var(--accent-emerald-bright)' }}
                      >
                        {b.name.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {b.name}
                        </span>
                        {b.isOfficial && (
                          <span
                            className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                            style={{ background: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald-bright)' }}
                          >
                            Official
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                        {b.repo}
                      </div>
                    </div>
                  </div>
                  {b.description && (
                    <p className="text-xs line-clamp-2" style={{ color: 'var(--text-secondary)' }}>
                      {b.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2 border-t text-[11px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <span className="flex items-center gap-2">
                    <span>{b.patchCount} patches</span>
                    <span className="inline-flex items-center gap-0.5">
                      <Star className="w-3 h-3" style={{ color: 'var(--accent-amber)' }} /> {b.stars}
                    </span>
                    <span>{formatRelativeTime(b.updatedAt)}</span>
                  </span>
                  <button
                    onClick={() =>
                      onAddToMerger({
                        packageName: b.targetApps[0] || '',
                        bundles: [b.repo],
                      })
                    }
                    className="smedia-btn-primary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                  >
                    <Combine className="w-3 h-3" /> Merge
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {remaining > 0 && (
          <div className="pt-2 flex justify-center">
            <button
              onClick={() => setVisibleCount((prev) => prev + BUNDLE_PAGE_SIZE)}
              className="smedia-btn-secondary px-6 py-2 text-xs font-semibold cursor-pointer tabular-nums"
            >
              Load more bundles ({remaining.toLocaleString()} remaining)
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
