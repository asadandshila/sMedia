import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Loader2,
  Plus,
  Rocket,
  Trash2,
} from 'lucide-react';
import { commitMatrixEntryToGitHub, openExternalUrl, triggerBuildWorkflow } from '../services/feed';
import { toSMediaPackageName } from '../services/packageName';
import type { MergerPrefill, PipelineConfig } from '../types';

interface UniversalMergerViewProps {
  prefill: MergerPrefill | null;
  config: PipelineConfig;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

export function UniversalMergerView({ prefill, config, onNotify }: UniversalMergerViewProps) {
  const [appId, setAppId] = useState(prefill?.appId || 'youtube');
  const [appName, setAppName] = useState(prefill?.appName || 'YouTube');
  const [packageName, setPackageName] = useState(prefill?.packageName || 'com.google.android.youtube');
  const [category, setCategory] = useState(prefill?.category || 'Video');
  const [recommendedVersion, setRecommendedVersion] = useState('latest');

  const [engine, setEngine] = useState<'morphe' | 'revanced'>('morphe');
  const [bundles, setBundles] = useState<string[]>(prefill?.bundles || ['MorpheApp/morphe-patches']);
  const [newBundle, setNewBundle] = useState('');
  const categoryOptions = Array.from(
    new Set([
      'Video',
      'Music & Audio',
      'Social & Communication',
      'Productivity',
      'Tools & Utilities',
      'Games',
      'Lifestyle, Fitness & Sports',
      'Shopping & Finance',
      'News, Media & Books',
      'Photography & Design',
      'Education',
      'Maps & Navigation',
      'Personalization',
      'Weather',
      'Companions',
      'Other',
      ...(prefill?.category ? [prefill.category] : []),
    ])
  );
  const [stripLibs, setStripLibs] = useState('arm64-v8a');
  const [continueOnError, setContinueOnError] = useState(true);
  const [force, setForce] = useState(true);
  const [sideBySide, setSideBySide] = useState(true);
  const [patchedPackageName, setPatchedPackageName] = useState(() => toSMediaPackageName(prefill?.appName || 'youtube'));
  const [excludeText, setExcludeText] = useState('');
  const [featuresText, setFeaturesText] = useState(
    'Block Ads\nSponsorBlock & Return Dislike\nBackground Playback\nAMOLED Theme'
  );

  const [copied, setCopied] = useState(false);
  const [pushing, setPushing] = useState(false);
  const cleanRepo =
    config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '') ||
    'asadandshila/sMedia';
  const hasToken = Boolean(config.githubToken.trim());

  useEffect(() => {
    if (!prefill) return;
    if (prefill.appId) setAppId(prefill.appId);
    if (prefill.appName) {
      setAppName(prefill.appName);
      setPatchedPackageName(toSMediaPackageName(prefill.appName));
    }
    if (prefill.packageName) setPackageName(prefill.packageName);
    if (prefill.category) setCategory(prefill.category);
    if (prefill.bundles && prefill.bundles.length > 0) {
      setBundles((prev) => Array.from(new Set([...prev, ...prefill.bundles!])));
    }
  }, [prefill]);

  const matrixEntry = {
    id: appId.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'custom-app',
    packageName: packageName.trim(),
    ...(sideBySide
      ? {
          patchedPackageName: patchedPackageName.trim() || toSMediaPackageName(appName || appId),
          sideBySide: true,
        }
      : { sideBySide: false }),
    name: appName.trim(),
    category,
    description: `Universal merged build for ${appName.trim()} combining ${bundles.length} patch bundle(s).`,
    recommendedVersion: recommendedVersion.trim() || 'latest',
    stockSource: {
      type: 'stock-release-tag',
      assetName: `${packageName.trim()}.apk`,
    },
    apkMirrorUrl: `https://www.apkmirror.com/?s=${encodeURIComponent(packageName.trim())}`,
    apkPureUrl: `https://apkpure.com/search?q=${encodeURIComponent(packageName.trim())}`,
    variants: [
      {
        id: 'universal',
        label: 'Universal Merged',
        patcher: 'universal',
        enabled: true,
        features: featuresText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        stages: [
          {
            engine,
            bundles,
            continueOnError,
            stripLibs: stripLibs.trim() || undefined,
            force,
            excludePatches: excludeText
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean),
            options: {},
          },
        ],
      },
    ],
  };

  const jsonPreview = JSON.stringify(matrixEntry, null, 2);

  const handleAddBundle = () => {
    const clean = newBundle.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
    if (!clean) return;
    if (!bundles.includes(clean)) setBundles((prev) => [...prev, clean]);
    setNewBundle('');
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(jsonPreview);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    onNotify('Copied universal recipe JSON.');
  };

  const handleSaveFile = async () => {
    const fileName = `smedia-recipe-${matrixEntry.id}.json`;
    if (window.smediaDesktop?.saveJson) {
      const ok = await window.smediaDesktop.saveJson(fileName, jsonPreview);
      if (ok) onNotify(`Saved ${fileName}`);
      return;
    }
    const blob = new Blob([jsonPreview], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePushAndBuild = async () => {
    setPushing(true);
    try {
      await commitMatrixEntryToGitHub(config, matrixEntry as unknown as Record<string, unknown>);
      await triggerBuildWorkflow(config, { app_filter: matrixEntry.id, patcher_filter: 'universal', force_rebuild: true });
      onNotify(`Committed ${matrixEntry.id} to build-matrix.json and triggered GitHub Actions!`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub push failed', 'error');
    } finally {
      setPushing(false);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Builder Column */}
      <div className="xl:col-span-7 space-y-5">
        <section className="smedia-surface rounded-2xl p-5 space-y-4">
          <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
            Target app
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>App ID</label>
              <input value={appId} onChange={(e) => setAppId(e.target.value)} className="smedia-input w-full px-3 py-2 text-xs font-mono" />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Display name</label>
              <input value={appName} onChange={(e) => setAppName(e.target.value)} className="smedia-input w-full px-3 py-2 text-xs" />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Package name</label>
              <input value={packageName} onChange={(e) => setPackageName(e.target.value)} className="smedia-input w-full px-3 py-2 text-xs font-mono" />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Category</label>
              <select value={category} onChange={(e) => setCategory(e.target.value)} className="smedia-input w-full px-3 py-2 text-xs">
                {categoryOptions.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>
          </div>
        </section>

        <section className="smedia-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              Merge multiple patch bundles
            </h2>
            <select value={engine} onChange={(e) => setEngine(e.target.value as 'morphe' | 'revanced')} className="smedia-input px-3 py-1.5 text-xs">
              <option value="morphe">Morphe Engine (multi-bundle)</option>
              <option value="revanced">ReVanced Engine (.rvp)</option>
            </select>
          </div>

          <div className="flex gap-2">
            <input
              value={newBundle}
              onChange={(e) => setNewBundle(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddBundle()}
              placeholder="owner/repo (e.g. MorpheApp/morphe-patches)"
              className="smedia-input flex-1 px-3 py-2 text-xs font-mono"
            />
            <button onClick={handleAddBundle} className="smedia-btn-secondary px-3 py-2 text-xs flex items-center gap-1 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>

          <div className="space-y-1.5">
            {bundles.map((b) => (
              <div
                key={b}
                className="smedia-raised rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono"
              >
                <span className="truncate" style={{ color: 'var(--accent-emerald-bright)' }}>{b}</span>
                <button
                  onClick={() => setBundles((prev) => prev.filter((x) => x !== b))}
                  className="p-1 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Strip libs ABI</label>
              <input value={stripLibs} onChange={(e) => setStripLibs(e.target.value)} className="smedia-input w-full px-3 py-2 text-xs font-mono" />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Target app version</label>
              <input value={recommendedVersion} onChange={(e) => setRecommendedVersion(e.target.value)} className="smedia-input w-full px-3 py-2 text-xs font-mono" />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Merged feature highlights (one per line)</label>
              <textarea rows={3} value={featuresText} onChange={(e) => setFeaturesText(e.target.value)} className="smedia-input w-full px-3 py-2 text-xs" />
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>Exclude conflicting patches (one per line)</label>
              <textarea rows={3} value={excludeText} onChange={(e) => setExcludeText(e.target.value)} placeholder="Custom branding" className="smedia-input w-full px-3 py-2 text-xs font-mono" />
            </div>
          </div>

          <div className="flex flex-wrap gap-5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={continueOnError} onChange={(e) => setContinueOnError(e.target.checked)} className="accent-emerald-500" />
              Conflict-safe (--continue-on-error)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} className="accent-emerald-500" />
              Force version compatibility (--force)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={sideBySide} onChange={(e) => setSideBySide(e.target.checked)} className="accent-emerald-500" />
              Side-by-side install (smedia.&lt;app&gt;.com)
            </label>
          </div>
          {sideBySide && (
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--accent-emerald-bright)' }}>
                Patched side-by-side package name
              </label>
              <input
                value={patchedPackageName}
                onChange={(e) => setPatchedPackageName(e.target.value)}
                placeholder="smedia.youtube.com"
                className="smedia-input w-full px-3 py-2 text-xs font-mono"
              />
            </div>
          )}
        </section>
      </div>

      {/* Live JSON Output Column */}
      <div className="xl:col-span-5 space-y-4">
        <section className="smedia-surface rounded-2xl p-5 flex flex-col gap-3 h-full">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              pipeline/build-matrix.json entry
            </h3>
            <div className="flex items-center gap-1.5">
              <button onClick={handleCopy} className="smedia-btn-secondary px-2.5 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer">
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button onClick={handleSaveFile} className="smedia-btn-secondary px-2.5 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer">
                <Download className="w-3 h-3" /> Save JSON
              </button>
            </div>
          </div>

          <pre
            className="flex-1 overflow-auto rounded-xl p-3.5 text-[11px] font-mono leading-relaxed"
            style={{ background: 'var(--log-bg)', color: '#B7E4C7', maxHeight: '460px' }}
          >
            {jsonPreview}
          </pre>

          <button
            onClick={handlePushAndBuild}
            disabled={pushing || bundles.length === 0 || !hasToken}
            className="smedia-btn-primary w-full py-2.5 text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {pushing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Rocket className="w-4 h-4" />}
            {pushing ? 'Pushing to GitHub...' : 'Push to GitHub & trigger build'}
          </button>
          {!hasToken ? (
            <div
              className="rounded-xl p-3 space-y-2 border text-[11px]"
              style={{ background: 'var(--bg-raised)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              <div className="font-medium" style={{ color: 'var(--accent-amber)' }}>
                No GitHub token needed for manual 2-click edit:
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => {
                    handleCopy();
                    openExternalUrl(`https://github.com/${cleanRepo}/edit/main/pipeline/build-matrix.json`);
                  }}
                  className="smedia-btn-secondary px-2.5 py-1 text-[11px] cursor-pointer"
                >
                  1. Copy &amp; Edit build-matrix.json
                </button>
                <button
                  onClick={() => openExternalUrl(`https://github.com/${cleanRepo}/actions/workflows/build-apks.yml`)}
                  className="smedia-btn-secondary px-2.5 py-1 text-[11px] cursor-pointer"
                >
                  2. Run Build APKs Action
                </button>
              </div>
              <div style={{ color: 'var(--text-muted)' }}>
                Or add a fine-grained PAT (<code>Contents: R/W</code>, <code>Actions: R/W</code>) in <strong>Pipeline &amp; Settings</strong> for 1-click pushes.
              </div>
            </div>
          ) : (
            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              Commits this recipe directly to <code>pipeline/build-matrix.json</code> and dispatches <code>build-apks.yml</code>.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
