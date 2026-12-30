import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Terminal,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  commitMatrixEntryToGitHub,
  formatBytes,
  openExternalUrl,
  triggerBuildWorkflow,
  triggerCustomBuildWorkflow,
} from '../services/feed';
import { toSMediaPackageName } from '../services/packageName';
import { buildApkMirrorUrl, buildApkPureUrl } from '../services/storeLinks';
import {
  fetchLivePatchesForApp,
  filterActiveBundles,
  type BundlePatchItem,
} from '../services/patchLoader';
import type {
  AdbDevice,
  CustomBuildResult,
  MergerPrefill,
  PipelineConfig,
} from '../types';

interface UniversalMergerViewProps {
  prefill: MergerPrefill | null;
  config: PipelineConfig;
  adbDevices?: AdbDevice[];
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

const DEFAULT_CATEGORIES = [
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
];

function slugifyId(val: string): string {
  return val.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom-app';
}

export function UniversalMergerView({
  prefill,
  config,
  adbDevices = [],
  onNotify,
}: UniversalMergerViewProps) {
  const [appId, setAppId] = useState(prefill?.appId || 'youtube');
  const [appName, setAppName] = useState(prefill?.appName || 'YouTube');
  const [packageName, setPackageName] = useState(prefill?.packageName || 'com.google.android.youtube');
  const [category, setCategory] = useState(prefill?.category || 'Video');

  // Branding (custom launcher name & icon — keep stock preview separate so we don't trigger slow branding unnecessarily)
  const [customAppName, setCustomAppName] = useState(prefill?.appName ? `sMedia ${prefill.appName}` : '');
  const [customIconUrl, setCustomIconUrl] = useState('');
  const [customIconPreview, setCustomIconPreview] = useState('');
  const [stockIconPreview, setStockIconPreview] = useState(prefill?.iconUrl || '');
  const iconFileRef = useRef<HTMLInputElement | null>(null);

  // Target version, ABI, cloning
  const [recommendedVersion, setRecommendedVersion] = useState(prefill?.recommendedVersion || 'latest');
  const [bundles, setBundles] = useState<string[]>(() =>
    filterActiveBundles(prefill?.bundles?.length ? prefill.bundles : ['MorpheApp/morphe-patches'])
  );
  const [newBundle, setNewBundle] = useState('');
  const [stripLibs, setStripLibs] = useState('arm64-v8a');
  const [continueOnError, setContinueOnError] = useState(true);
  const [force, setForce] = useState(true);
  const [exclusive, setExclusive] = useState(false);
  const [sideBySide, setSideBySide] = useState(prefill?.sideBySide !== false);
  const [patchedPackageName, setPatchedPackageName] = useState(
    prefill?.patchedPackageName || toSMediaPackageName(prefill?.appName || 'youtube')
  );

  // Live patches from bundles' patches-list.json
  const [loadedPatches, setLoadedPatches] = useState<BundlePatchItem[]>([]);
  const [compatVersions, setCompatVersions] = useState<string[]>([]);
  const [bundleVersions, setBundleVersions] = useState<Record<string, string>>({});
  const [patchLoadErrors, setPatchLoadErrors] = useState<string[]>([]);
  const [loadingPatches, setLoadingPatches] = useState(false);
  const [patchSearch, setPatchSearch] = useState('');
  const [selectedPatches, setSelectedPatches] = useState<Set<string>>(new Set());
  const [patchOptions, setPatchOptions] = useState<Record<string, string>>({});
  const [showJson, setShowJson] = useState(false);

  // Actions state
  const [copied, setCopied] = useState(false);
  const [pinToStore, setPinToStore] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [localBuilding, setLocalBuilding] = useState(false);
  const [buildLogs, setBuildLogs] = useState<string[]>([]);
  const [buildResult, setBuildResult] = useState<CustomBuildResult | null>(null);
  const [installingAdb, setInstallingAdb] = useState(false);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  interface SavedPreset {
    id: string;
    label: string;
    appName: string;
    packageName: string;
    category: string;
    customAppName: string;
    recommendedVersion: string;
    stripLibs: string;
    sideBySide: boolean;
    patchedPackageName: string;
    force: boolean;
    exclusive: boolean;
    bundles: string[];
    includePatches: string[];
    excludePatches: string[];
    options: Record<string, string>;
  }
  const PRESETS_KEY = 'smedia-saved-presets-v1';
  const [savedPresets, setSavedPresets] = useState<SavedPreset[]>(() => {
    try {
      const raw = localStorage.getItem(PRESETS_KEY);
      return raw ? (JSON.parse(raw) as SavedPreset[]) : [];
    } catch {
      return [];
    }
  });

  const cleanRepo =
    config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '') ||
    'asadandshila/sMedia';
  const hasToken = Boolean(config.githubToken.trim());
  const isDesktop = Boolean(window.smediaDesktop?.buildCustomApk);

  const categoryOptions = useMemo(
    () => Array.from(new Set([...DEFAULT_CATEGORIES, ...(prefill?.category ? [prefill.category] : [])])),
    [prefill?.category]
  );

  // Reset form cleanly when user clicks "Customize" on ANY new app (fixes stale YouTube defaults bug!)
  useEffect(() => {
    if (!prefill) return;
    const nextName = prefill.appName || prefill.packageName || 'Custom App';
    const nextPkg = prefill.packageName || '';
    setAppId(prefill.appId || slugifyId(nextName));
    setAppName(nextName);
    if (nextPkg) setPackageName(nextPkg);
    if (prefill.category) setCategory(prefill.category);
    setCustomAppName('');
    setCustomIconUrl('');
    setCustomIconPreview('');
    setStockIconPreview(prefill.iconUrl || '');
    setRecommendedVersion(prefill.recommendedVersion || 'latest');
    setSideBySide(prefill.sideBySide !== false);
    setPatchedPackageName(prefill.patchedPackageName || toSMediaPackageName(nextName));

    const cleaned = filterActiveBundles(prefill.bundles || []);
    setBundles(cleaned.length > 0 ? cleaned : ['MorpheApp/morphe-patches']);
    setPatchOptions(prefill.options ? { ...prefill.options } : {});
    setExclusive(Boolean(prefill.includePatches?.length));
    setBuildResult(null);
    setBuildLogs([]);
  }, [prefill]);

  // Subscribe to Desktop live local build logs
  useEffect(() => {
    if (!window.smediaDesktop?.onBuildLog) return;
    return window.smediaDesktop.onBuildLog((line) => {
      setBuildLogs((prev) => [...prev.slice(-250), line]);
    });
  }, []);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [buildLogs]);

  // Load real patches & compatible versions whenever bundles or packageName change
  const loadPatches = async () => {
    if (!packageName.trim() || bundles.length === 0) {
      setLoadedPatches([]);
      setCompatVersions([]);
      return;
    }
    setLoadingPatches(true);
    try {
      const data = await fetchLivePatchesForApp(bundles, packageName.trim());
      setLoadedPatches(data.patches);
      setCompatVersions(data.versions);
      setBundleVersions(data.bundleVersions);
      setPatchLoadErrors(data.errors);

      // Default selection: prefill includePatches if provided, else bundle defaults/recommended
      const nextSelected = new Set<string>();
      if (prefill?.includePatches && prefill.includePatches.length > 0 && prefill.packageName === packageName) {
        prefill.includePatches.forEach((p) => nextSelected.add(p));
      } else {
        const exc = new Set(prefill?.excludePatches || []);
        for (const p of data.patches) {
          if (p.isDefault && !exc.has(p.name)) nextSelected.add(p.name);
        }
      }
      setSelectedPatches(nextSelected);
    } finally {
      setLoadingPatches(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      void loadPatches();
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundles.join(','), packageName]);

  const includeList = useMemo(() => {
    if (!exclusive) {
      // Non-exclusive: explicitly include any non-default patch the user turned ON
      return loadedPatches.filter((p) => !p.isDefault && selectedPatches.has(p.name)).map((p) => p.name);
    }
    return Array.from(selectedPatches);
  }, [exclusive, loadedPatches, selectedPatches]);

  const excludeList = useMemo(() => {
    if (exclusive) return [];
    // Non-exclusive: explicitly exclude any default patch the user turned OFF
    return loadedPatches.filter((p) => p.isDefault && !selectedPatches.has(p.name)).map((p) => p.name);
  }, [exclusive, loadedPatches, selectedPatches]);

  const realFeatures = useMemo(() => {
    const picked = loadedPatches.filter((p) => selectedPatches.has(p.name)).map((p) => p.name);
    if (picked.length > 0) return picked.slice(0, 6);
    if (prefill?.features?.length) return prefill.features.slice(0, 6);
    return ['Custom patches', 'Side-by-side ready'];
  }, [loadedPatches, selectedPatches, prefill?.features]);

  const cleanedBundles = filterActiveBundles(bundles);
  const cleanOptions = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(patchOptions)) {
      if (k.trim() && String(v).trim() !== '') out[k.trim()] = String(v).trim();
    }
    return out;
  }, [patchOptions]);

  const matrixEntry = useMemo(() => {
    const safeId = slugifyId(appId || appName);
    const trimmedName = appName.trim() || safeId;
    const trimmedCustomName = customAppName.trim();
    const isHttpIcon = /^https?:\/\//i.test(customIconUrl.trim());
    return {
      id: safeId,
      packageName: packageName.trim(),
      ...(sideBySide
        ? {
            patchedPackageName: patchedPackageName.trim() || toSMediaPackageName(trimmedName),
            sideBySide: true,
          }
        : { sideBySide: false }),
      name: trimmedName,
      ...(trimmedCustomName ? { customAppName: trimmedCustomName } : {}),
      ...(isHttpIcon ? { iconUrl: customIconUrl.trim(), customIconUrl: customIconUrl.trim() } : {}),
      category,
      description: `Custom build for ${trimmedName}${trimmedCustomName ? ` (label: ${trimmedCustomName})` : ''} using ${cleanedBundles.join(', ')}.`,
      recommendedVersion: recommendedVersion.trim() || 'latest',
      stockSource: {
        type: 'stock-release-tag',
        assetName: `${packageName.trim()}.apk`,
        autoFetch: true,
      },
      apkMirrorUrl: buildApkMirrorUrl(packageName.trim()),
      apkPureUrl: buildApkPureUrl(packageName.trim()),
      variants: [
        {
          id: 'custom',
          label: trimmedCustomName || 'Custom Build',
          patcher: 'universal',
          enabled: true,
          sideBySide,
          ...(trimmedCustomName ? { customAppName: trimmedCustomName } : {}),
          ...(isHttpIcon ? { customIconUrl: customIconUrl.trim() } : {}),
          features: realFeatures,
          stages: [
            {
              engine: 'morphe',
              bundles: cleanedBundles,
              continueOnError,
              stripLibs: stripLibs.trim() || undefined,
              force,
              exclusive,
              includePatches: includeList,
              excludePatches: excludeList,
              options: cleanOptions,
            },
          ],
        },
      ],
    };
  }, [
    appId,
    appName,
    packageName,
    sideBySide,
    patchedPackageName,
    customAppName,
    customIconUrl,
    category,
    cleanedBundles,
    recommendedVersion,
    realFeatures,
    continueOnError,
    stripLibs,
    force,
    exclusive,
    includeList,
    excludeList,
    cleanOptions,
  ]);

  const jsonPreview = JSON.stringify(matrixEntry, null, 2);

  const visiblePatches = useMemo(() => {
    const t = patchSearch.trim().toLowerCase();
    if (!t) return loadedPatches;
    return loadedPatches.filter(
      (p) =>
        p.name.toLowerCase().includes(t) ||
        p.description.toLowerCase().includes(t) ||
        p.bundle.toLowerCase().includes(t) ||
        p.category.toLowerCase().includes(t)
    );
  }, [loadedPatches, patchSearch]);

  const handleTogglePatch = (name: string) => {
    setSelectedPatches((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handlePickIcon = async () => {
    if (window.smediaDesktop?.pickImageFile) {
      const res = await window.smediaDesktop.pickImageFile();
      if (res) {
        setCustomIconUrl(res.filePath);
        setCustomIconPreview(res.dataUrl);
        onNotify('Custom logo selected — ready for local APK branding!');
      }
      return;
    }
    iconFileRef.current?.click();
  };

  const handleWebIconFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onNotify('Choose a PNG, JPG, or WebP image.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      setCustomIconUrl(dataUrl);
      setCustomIconPreview(dataUrl);
      onNotify('Logo preview loaded (for cloud CI builds, paste a public PNG URL or build locally in sMedia Desktop).');
    };
    reader.readAsDataURL(file);
  };

  const handleAddBundle = () => {
    const clean = filterActiveBundles([newBundle])[0];
    if (!clean) {
      onNotify('Enter a valid active owner/repo bundle (dead ReVanced/revanced-patches is ignored).', 'error');
      return;
    }
    if (!bundles.includes(clean)) setBundles((prev) => [...prev, clean]);
    setNewBundle('');
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(jsonPreview);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    onNotify('Copied custom build JSON.');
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

  const handleLocalBuild = async () => {
    if (!window.smediaDesktop?.buildCustomApk) return;
    if (!packageName.trim() || cleanedBundles.length === 0) {
      onNotify('Enter a package name and at least one patch bundle.', 'error');
      return;
    }
    setLocalBuilding(true);
    setBuildResult(null);
    setBuildLogs([`Starting local build for ${appName} (${packageName})...`]);
    try {
      const res = await window.smediaDesktop.buildCustomApk({
        id: matrixEntry.id,
        packageName: packageName.trim(),
        patchedPackageName: sideBySide ? patchedPackageName.trim() || toSMediaPackageName(appName) : packageName.trim(),
        sideBySide,
        name: appName.trim(),
        customAppName: customAppName.trim() || undefined,
        customIconUrl: customIconUrl.trim() || undefined,
        category,
        recommendedVersion: recommendedVersion.trim() || 'latest',
        stripLibs: stripLibs.trim() || undefined,
        force,
        exclusive,
        bundles: cleanedBundles,
        includePatches: includeList,
        excludePatches: excludeList,
        options: cleanOptions,
      });
      setBuildResult(res);
      if (res.ok) onNotify(`Built custom APK: ${res.appLabel || appName} (${res.packageName})`);
      else onNotify(res.error || 'Local APK build failed', 'error');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Local build error';
      setBuildResult({ ok: false, error: msg });
      onNotify(msg, 'error');
    } finally {
      setLocalBuilding(false);
    }
  };

  const handleCloudBuild = async () => {
    if (!hasToken) {
      onNotify('Add a GitHub PAT in Settings, or use Local Build in sMedia Desktop (no token needed).', 'error');
      return;
    }
    setPushing(true);
    try {
      if (pinToStore) {
        await commitMatrixEntryToGitHub(config, matrixEntry as unknown as Record<string, unknown>);
        await triggerBuildWorkflow(config, {
          app_filter: matrixEntry.id,
          patcher_filter: 'all',
          force_rebuild: true,
        });
        onNotify(`Pinned ${matrixEntry.id} to build-matrix.json & triggered Build APKs!`);
      } else {
        await triggerCustomBuildWorkflow(config, {
          package_name: packageName.trim(),
          app_name: appName.trim(),
          custom_app_name: customAppName.trim() || undefined,
          custom_icon_url: customIconUrl.trim() || undefined,
          patched_package_name: sideBySide ? patchedPackageName.trim() || toSMediaPackageName(appName) : '',
          side_by_side: sideBySide,
          bundles: cleanedBundles,
          target_version: recommendedVersion.trim() || 'latest',
          strip_libs: stripLibs.trim() || '',
          force,
          exclusive,
          include_patches: includeList,
          exclude_patches: excludeList,
          options: cleanOptions,
        });
        onNotify(`Dispatched custom-build.yml on ${cleanRepo}! Your APK will appear in custom-builds release.`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub dispatch failed', 'error');
    } finally {
      setPushing(false);
    }
  };

  const handleInstallResultAdb = async () => {
    const dev = adbDevices.find((d) => d.state === 'device');
    if (!dev || !buildResult?.outputPath || !window.smediaDesktop?.adbInstall) {
      onNotify('Connect an Android phone with USB debugging enabled first.', 'error');
      return;
    }
    setInstallingAdb(true);
    try {
      const res = await window.smediaDesktop.adbInstall({ serial: dev.serial, filePath: buildResult.outputPath });
      onNotify(res.ok ? `Installed to ${dev.model}!` : `ADB error: ${res.output}`, res.ok ? 'ok' : 'error');
    } finally {
      setInstallingAdb(false);
    }
  };

  const persistPresets = (next: SavedPreset[]) => {
    setSavedPresets(next);
    try {
      localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  };

  const handleSavePreset = () => {
    const label = `${customAppName.trim() || appName.trim()} (${recommendedVersion.trim() || 'latest'})`;
    const next: SavedPreset = {
      id: `${slugifyId(appName)}-${Date.now()}`,
      label,
      appName: appName.trim(),
      packageName: packageName.trim(),
      category,
      customAppName: customAppName.trim(),
      recommendedVersion: recommendedVersion.trim() || 'latest',
      stripLibs,
      sideBySide,
      patchedPackageName: patchedPackageName.trim(),
      force,
      exclusive,
      bundles: cleanedBundles,
      includePatches: includeList,
      excludePatches: excludeList,
      options: cleanOptions,
    };
    persistPresets([next, ...savedPresets.filter((p) => p.label !== label)].slice(0, 16));
    onNotify(`Saved preset: ${label}`);
  };

  const applyPreset = (p: SavedPreset) => {
    setAppId(slugifyId(p.appName));
    setAppName(p.appName);
    setPackageName(p.packageName);
    setCategory(p.category || category);
    setCustomAppName(p.customAppName || '');
    setRecommendedVersion(p.recommendedVersion || 'latest');
    setStripLibs(p.stripLibs ?? 'arm64-v8a');
    setSideBySide(p.sideBySide !== false);
    setPatchedPackageName(p.patchedPackageName || toSMediaPackageName(p.appName));
    setForce(p.force !== false);
    setExclusive(Boolean(p.exclusive));
    if (p.bundles?.length) setBundles(filterActiveBundles(p.bundles));
    setPatchOptions(p.options || {});
    if (p.includePatches?.length) setSelectedPatches(new Set(p.includePatches));
    onNotify(`Loaded preset: ${p.label}`);
  };

  const handleImportRecipeFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}')) as {
          name?: string;
          packageName?: string;
          category?: string;
          customAppName?: string;
          recommendedVersion?: string;
          sideBySide?: boolean;
          patchedPackageName?: string;
          variants?: Array<{
            stages?: Array<{
              bundles?: string[];
              stripLibs?: string;
              force?: boolean;
              exclusive?: boolean;
              includePatches?: string[];
              excludePatches?: string[];
              options?: Record<string, string>;
            }>;
          }>;
        };
        const st = parsed.variants?.[0]?.stages?.[0];
        if (!parsed.packageName) throw new Error('Missing packageName in recipe JSON.');
        applyPreset({
          id: `imp-${Date.now()}`,
          label: parsed.name || parsed.packageName,
          appName: parsed.name || parsed.packageName,
          packageName: parsed.packageName,
          category: parsed.category || 'Productivity',
          customAppName: parsed.customAppName || '',
          recommendedVersion: parsed.recommendedVersion || 'latest',
          stripLibs: st?.stripLibs ?? 'arm64-v8a',
          sideBySide: parsed.sideBySide !== false,
          patchedPackageName: parsed.patchedPackageName || toSMediaPackageName(parsed.name || parsed.packageName),
          force: st?.force !== false,
          exclusive: Boolean(st?.exclusive),
          bundles: st?.bundles || ['MorpheApp/morphe-patches'],
          includePatches: st?.includePatches || [],
          excludePatches: st?.excludePatches || [],
          options: st?.options || {},
        });
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Invalid recipe JSON', 'error');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="p-6 max-w-7xl mx-auto grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Left Column: Branding + Bundles + Live Patches */}
      <div className="xl:col-span-7 space-y-5">
        {/* Saved Presets & Import JSON Bar */}
        <section className="smedia-surface rounded-2xl p-3.5 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span className="text-[11px] font-semibold mr-1" style={{ color: 'var(--text-muted)' }}>
              Presets:
            </span>
            {savedPresets.length === 0 ? (
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                None saved yet
              </span>
            ) : (
              savedPresets.map((p) => (
                <span
                  key={p.id}
                  className="smedia-raised rounded-lg px-2 py-1 text-[11px] inline-flex items-center gap-1.5 border"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <button
                    onClick={() => applyPreset(p)}
                    className="cursor-pointer hover:underline truncate max-w-[160px]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {p.label}
                  </button>
                  <button
                    onClick={() => persistPresets(savedPresets.filter((x) => x.id !== p.id))}
                    className="cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                    title="Remove preset"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={handleSavePreset}
              className="smedia-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3" /> Save Preset
            </button>
            <button
              onClick={() => importFileRef.current?.click()}
              className="smedia-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
            >
              <UploadCloud className="w-3 h-3" /> Import JSON
            </button>
            <input ref={importFileRef} type="file" accept=".json,application/json" className="hidden" onChange={handleImportRecipeFile} />
          </div>
        </section>

        {/* 1. Target App & Custom Branding */}
        <section className="smedia-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-base font-semibold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-emerald-bright)' }} />
              App identity, custom name &amp; logo
            </h2>
            <span className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
              Works on ALL 2,569+ apps
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-4 items-start">
            {/* Live Logo Preview & Picker */}
            <div className="flex flex-col items-center gap-2 shrink-0">
              <div
                className="w-20 h-20 rounded-2xl border flex items-center justify-center overflow-hidden"
                style={{ background: 'var(--bg-raised)', borderColor: 'var(--border-subtle)' }}
              >
                {customIconPreview || stockIconPreview ? (
                  <img
                    src={customIconPreview || stockIconPreview}
                    alt="App logo preview"
                    className="w-full h-full object-contain p-1.5"
                    onError={() => {
                      if (customIconPreview) setCustomIconPreview('');
                      else setStockIconPreview('');
                    }}
                  />
                ) : (
                  <span className="text-2xl font-bold" style={{ color: 'var(--accent-emerald-bright)' }}>
                    {(customAppName || appName || 'A').slice(0, 1).toUpperCase()}
                  </span>
                )}
              </div>
              <div className="flex gap-1">
                <button
                  onClick={handlePickIcon}
                  className="smedia-btn-secondary px-2 py-1 text-[10.5px] flex items-center gap-1 cursor-pointer"
                  title="Pick PNG/JPG/WebP logo"
                >
                  <ImagePlus className="w-3 h-3" /> Logo
                </button>
                <button
                  onClick={() => {
                    setCustomIconUrl('./logo.png');
                    setCustomIconPreview('./logo.png');
                  }}
                  className="smedia-btn-secondary px-2 py-1 text-[10.5px] cursor-pointer"
                  title="Use sMedia logo"
                >
                  sMedia
                </button>
                {customIconUrl && (
                  <button
                    onClick={() => {
                      setCustomIconUrl('');
                      setCustomIconPreview('');
                    }}
                    className="smedia-btn-secondary p-1 cursor-pointer"
                    title="Reset logo"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              <input ref={iconFileRef} type="file" accept="image/*" className="hidden" onChange={handleWebIconFile} />
            </div>

            {/* Name & Package Inputs */}
            <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-3 w-full">
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--accent-emerald-bright)' }}>
                  Custom app name (launcher label)
                </label>
                <input
                  value={customAppName}
                  onChange={(e) => setCustomAppName(e.target.value)}
                  placeholder={`e.g. My ${appName || 'App'} (blank = keep original)`}
                  className="smedia-input w-full px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                  Display name in store
                </label>
                <input
                  value={appName}
                  onChange={(e) => {
                    setAppName(e.target.value);
                    if (!prefill?.appId) setAppId(slugifyId(e.target.value));
                  }}
                  className="smedia-input w-full px-3 py-2 text-xs"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                  Custom logo URL (PNG/JPG/WebP — required for Cloud CI, or pick file above for Desktop)
                </label>
                <input
                  value={customIconUrl.startsWith('data:') ? '(local image attached)' : customIconUrl}
                  onChange={(e) => {
                    setCustomIconUrl(e.target.value);
                    setCustomIconPreview(e.target.value);
                  }}
                  placeholder="https://example.com/my-logo.png"
                  className="smedia-input w-full px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                  Original package name
                </label>
                <input
                  value={packageName}
                  onChange={(e) => setPackageName(e.target.value)}
                  className="smedia-input w-full px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                  Category
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="smedia-input w-full px-3 py-2 text-xs"
                >
                  {categoryOptions.map((cat) => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                Target stock version
              </label>
              <input
                list="smedia-compat-versions"
                value={recommendedVersion}
                onChange={(e) => setRecommendedVersion(e.target.value)}
                placeholder="latest"
                className="smedia-input w-full px-3 py-2 text-xs font-mono"
              />
              <datalist id="smedia-compat-versions">
                <option value="latest" />
                {compatVersions.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                CPU Architecture (ABI)
              </label>
              <select
                value={stripLibs}
                onChange={(e) => setStripLibs(e.target.value)}
                className="smedia-input w-full px-3 py-2 text-xs font-mono"
              >
                <option value="arm64-v8a">arm64-v8a (Modern phones)</option>
                <option value="arm64-v8a,armeabi-v7a">arm64-v8a + armeabi-v7a</option>
                <option value="">Keep all ABIs (Universal)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                Store App ID
              </label>
              <input
                value={appId}
                onChange={(e) => setAppId(e.target.value)}
                className="smedia-input w-full px-3 py-2 text-xs font-mono"
              />
            </div>
          </div>

                  {packageName.trim() === 'com.duolingo' && (
            <div
              className="rounded-xl p-3 border text-[11px] leading-relaxed"
              style={{ background: 'var(--accent-amber-soft)', borderColor: 'var(--accent-amber)', color: 'var(--text-primary)' }}
            >
              <strong>Note about Duolingo:</strong> Client-side bundles enable local patches (e.g. Super status and <em>Unlimited RampUp time</em>). Server-side features such as <strong>Duolingo Max AI Video Call</strong> and subscription/billing checks are enforced on Duolingo&apos;s servers and cannot be unlocked by an APK patch.
            </div>
          )}

          <div className="flex flex-wrap items-center gap-5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={sideBySide}
                onChange={(e) => setSideBySide(e.target.checked)}
                className="accent-emerald-500"
              />
              Side-by-side install
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={continueOnError}
                onChange={(e) => setContinueOnError(e.target.checked)}
                className="accent-emerald-500"
              />
              Conflict-safe
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={force}
                onChange={(e) => setForce(e.target.checked)}
                className="accent-emerald-500"
              />
              Force version (--force)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={exclusive}
                onChange={(e) => setExclusive(e.target.checked)}
                className="accent-emerald-500"
              />
              Exclusive (only checked)
            </label>
          </div>

          {sideBySide && (
            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--accent-emerald-bright)' }}>
                Side-by-side package name (installs alongside original app)
              </label>
              <input
                value={patchedPackageName}
                onChange={(e) => setPatchedPackageName(e.target.value)}
                placeholder="smedia.instagram.com"
                className="smedia-input w-full px-3 py-2 text-xs font-mono"
              />
            </div>
          )}
        </section>

        {/* 2. Patch Bundles */}
        <section className="smedia-surface rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              Patch bundles ({cleanedBundles.length})
            </h2>
            <button
              onClick={() => void loadPatches()}
              disabled={loadingPatches}
              className="smedia-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${loadingPatches ? 'animate-spin' : ''}`} />
              Reload patches
            </button>
          </div>

          <div className="flex gap-2">
            <input
              value={newBundle}
              onChange={(e) => setNewBundle(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddBundle()}
              placeholder="Add bundle repo (e.g. SysAdminDoc/HushGram)"
              className="smedia-input flex-1 px-3 py-2 text-xs font-mono"
            />
            <button onClick={handleAddBundle} className="smedia-btn-secondary px-3 py-2 text-xs flex items-center gap-1 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {cleanedBundles.map((b) => (
              <div
                key={b}
                className="smedia-raised rounded-xl px-3 py-1.5 flex items-center gap-2 text-xs font-mono border"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <span style={{ color: 'var(--accent-emerald-bright)' }}>{b}</span>
                {bundleVersions[b] && (
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {bundleVersions[b]}
                  </span>
                )}
                <button
                  onClick={() => setBundles((prev) => prev.filter((x) => x !== b))}
                  className="cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>

          {patchLoadErrors.length > 0 && (
            <div className="text-[11px]" style={{ color: 'var(--accent-amber)' }}>
              {patchLoadErrors.join(' · ')}
            </div>
          )}
        </section>

        {/* 3. Live Per-Patch Selector & Options */}
        <section className="smedia-surface rounded-2xl p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                Patches &amp; options ({selectedPatches.size}/{loadedPatches.length})
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Loaded live from GitHub <code>patches-list.json</code> for <code>{packageName}</code>
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                onClick={() =>
                  setSelectedPatches(new Set(loadedPatches.filter((p) => p.isDefault).map((p) => p.name)))
                }
                className="smedia-btn-secondary px-2 py-1 text-[11px] cursor-pointer"
              >
                Recommended
              </button>
              <button
                onClick={() => setSelectedPatches(new Set(loadedPatches.map((p) => p.name)))}
                className="smedia-btn-secondary px-2 py-1 text-[11px] cursor-pointer"
              >
                All
              </button>
              <button
                onClick={() => setSelectedPatches(new Set())}
                className="smedia-btn-secondary px-2 py-1 text-[11px] cursor-pointer"
              >
                None
              </button>
            </div>
          </div>

          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              value={patchSearch}
              onChange={(e) => setPatchSearch(e.target.value)}
              placeholder="Filter patches by name or description..."
              className="smedia-input w-full pl-8 pr-3 py-1.5 text-xs"
            />
          </div>

          {loadingPatches ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="w-4 h-4 animate-spin" /> Loading patches from GitHub...
            </div>
          ) : visiblePatches.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              No patches matched — custom app name &amp; custom logo branding still work on any APK!
            </div>
          ) : (
            <div className="max-h-96 overflow-y-auto space-y-2 pr-1">
              {visiblePatches.map((p) => {
                const checked = selectedPatches.has(p.name);
                return (
                  <div
                    key={`${p.bundle}:${p.name}`}
                    className="smedia-raised rounded-xl p-3 border space-y-2"
                    style={{
                      borderColor: checked ? 'var(--accent-emerald)' : 'var(--border-subtle)',
                    }}
                  >
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleTogglePatch(p.name)}
                        className="mt-0.5 accent-emerald-500"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {p.name}
                          </span>
                          {p.isDefault && (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                              style={{ background: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald-bright)' }}
                            >
                              Recommended
                            </span>
                          )}
                          <span className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                            {p.bundle.split('/')[1]}
                          </span>
                        </div>
                        {p.description && (
                          <div className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--text-secondary)' }}>
                            {p.description}
                          </div>
                        )}
                      </div>
                    </label>

                    {checked && p.options.length > 0 && (
                      <div className="pl-6 grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        {p.options.slice(0, 6).map((opt) => {
                          const val = patchOptions[opt.key] ?? (opt.defaultValue != null ? String(opt.defaultValue) : '');
                          return (
                            <div key={opt.key}>
                              <label className="block text-[10px] mb-0.5" style={{ color: 'var(--text-muted)' }}>
                                {opt.title} (<code>{opt.key}</code>)
                              </label>
                              {opt.values && Object.keys(opt.values).length > 0 ? (
                                <select
                                  value={val}
                                  onChange={(e) =>
                                    setPatchOptions((prev) => ({ ...prev, [opt.key]: e.target.value }))
                                  }
                                  className="smedia-input w-full px-2 py-1 text-[11px] font-mono"
                                >
                                  {Object.entries(opt.values).map(([label, v]) => (
                                    <option key={label} value={v ?? ''}>{label}</option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  value={val}
                                  onChange={(e) =>
                                    setPatchOptions((prev) => ({ ...prev, [opt.key]: e.target.value }))
                                  }
                                  className="smedia-input w-full px-2 py-1 text-[11px] font-mono"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Right Column: Build Actions (Local Desktop + Cloud CI + Fallback) + Logs + JSON */}
      <div className="xl:col-span-5 space-y-4">
        <section className="smedia-surface rounded-2xl p-5 space-y-4">
          <h3 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
            Build &amp; download custom APK
          </h3>

          {/* 1. Desktop Local Builder (Zero Token!) */}
          {isDesktop ? (
            <div
              className="rounded-xl p-3.5 space-y-2.5 border"
              style={{ background: 'var(--accent-emerald-soft)', borderColor: 'var(--accent-emerald)' }}
            >
              <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--accent-emerald-bright)' }}>
                <ShieldCheck className="w-4 h-4" /> Local Desktop Build (Zero GitHub Token Needed)
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Downloads stock APK via <code>apkeep</code>, applies your selected patches, renames launcher label/logo via <code>APKEditor</code>, aligns &amp; signs directly on your PC.
              </p>
              <button
                onClick={handleLocalBuild}
                disabled={localBuilding || cleanedBundles.length === 0}
                className="smedia-btn-primary w-full py-2.5 text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {localBuilding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Rocket className="w-4 h-4" />}
                {localBuilding ? 'Building custom APK locally...' : 'Build Custom APK Locally Now'}
              </button>
            </div>
          ) : (
            <div
              className="rounded-xl p-3.5 space-y-2 border text-xs"
              style={{ background: 'var(--bg-raised)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="font-semibold" style={{ color: 'var(--accent-emerald-bright)' }}>
                Want zero-token 1-click local builds?
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Public websites cannot push to GitHub without a token. Use <strong>sMedia Desktop</strong> to build &amp; rebrand any of the 2,569+ apps directly on your PC with zero token required — or add a PAT in Settings for 1-click Cloud CI builds below.
              </p>
              <button
                onClick={() =>
                  openExternalUrl(
                    `https://github.com/${cleanRepo}/releases/download/clients-latest/sMedia-Setup.exe`
                  )
                }
                className="smedia-btn-secondary px-3 py-1.5 text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Download sMedia-Setup.exe
              </button>
            </div>
          )}

          {/* Local Build Result Card */}
          {buildResult && (
            <div
              className="rounded-xl p-3.5 border space-y-2 text-xs"
              style={{
                background: buildResult.ok ? 'var(--bg-raised)' : '#36181A',
                borderColor: buildResult.ok ? 'var(--accent-emerald)' : 'var(--accent-danger)',
              }}
            >
              {buildResult.ok ? (
                <>
                  <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--accent-emerald-bright)' }}>
                    <CheckCircle2 className="w-4 h-4" /> Custom APK Ready!
                  </div>
                  <div className="text-[11px] font-mono space-y-0.5" style={{ color: 'var(--text-secondary)' }}>
                    <div>Label: <strong>{buildResult.appLabel || customAppName || appName}</strong></div>
                    <div>Package: <strong>{buildResult.packageName}</strong></div>
                    {buildResult.packageName && buildResult.packageName !== packageName.trim() ? (
                      <div style={{ color: 'var(--accent-emerald-bright)' }}>
                        Side-by-side: Yes (installs alongside {packageName.trim()})
                      </div>
                    ) : (
                      <div style={{ color: 'var(--accent-amber)' }}>
                        Same package as original — uninstall {packageName.trim()} first
                      </div>
                    )}
                    <div>Version: v{buildResult.versionName} · {formatBytes(buildResult.fileSize)}</div>
                    {buildResult.abis?.length ? <div>ABI: {buildResult.abis.join(', ')}</div> : null}
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    {buildResult.outputPath && (
                      <button
                        onClick={() => window.smediaDesktop?.revealFile(buildResult.outputPath!)}
                        className="smedia-btn-secondary px-2.5 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer"
                      >
                        <FolderOpen className="w-3 h-3" /> Reveal APK
                      </button>
                    )}
                    <button
                      onClick={handleInstallResultAdb}
                      disabled={installingAdb || adbDevices.length === 0}
                      className="smedia-btn-primary px-2.5 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      {installingAdb ? <Loader2 className="w-3 h-3 animate-spin" /> : <Smartphone className="w-3 h-3" />}
                      Install via ADB
                    </button>
                  </div>
                </>
              ) : (
                <div style={{ color: '#FCA5A5' }}>{buildResult.error}</div>
              )}
            </div>
          )}

          {/* Live Console Logs */}
          {buildLogs.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <span className="flex items-center gap-1"><Terminal className="w-3 h-3" /> Build output</span>
                <button onClick={() => setBuildLogs([])} className="cursor-pointer hover:underline">
                  Clear
                </button>
              </div>
              <pre
                className="rounded-xl p-3 text-[10.5px] font-mono overflow-auto max-h-56 leading-relaxed whitespace-pre-wrap"
                style={{ background: 'var(--log-bg)', color: '#B7E4C7' }}
              >
                {buildLogs.join('\n')}
                <div ref={logEndRef} />
              </pre>
            </div>
          )}

          {/* 2. GitHub Cloud CI Build */}
          <div className="pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                GitHub Actions Cloud Build
              </span>
              <label className="flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={pinToStore}
                  onChange={(e) => setPinToStore(e.target.checked)}
                  className="accent-emerald-500"
                />
                Pin to Store
              </label>
            </div>

            <button
              onClick={handleCloudBuild}
              disabled={pushing || cleanedBundles.length === 0 || !hasToken}
              className="smedia-btn-secondary w-full py-2.5 text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {pushing ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
              {pushing
                ? 'Dispatching GitHub Action...'
                : hasToken
                  ? pinToStore
                    ? 'Commit to Store & Trigger Cloud Build'
                    : 'Trigger Custom Cloud Build (1-Click)'
                  : 'Add GitHub PAT in Settings for 1-Click Cloud Build'}
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => openExternalUrl(`https://github.com/${cleanRepo}/actions/workflows/custom-build.yml`)}
                className="smedia-btn-secondary px-2.5 py-1.5 text-[11px] flex items-center justify-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" /> Open custom-build.yml
              </button>
              <button
                onClick={() => {
                  handleCopy();
                  openExternalUrl(`https://github.com/${cleanRepo}/edit/main/pipeline/build-matrix.json`);
                }}
                className="smedia-btn-secondary px-2.5 py-1.5 text-[11px] flex items-center justify-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3" /> Copy &amp; Edit matrix
              </button>
            </div>
            <button
              onClick={() => openExternalUrl(`https://github.com/${cleanRepo}/releases/tag/custom-builds`)}
              className="w-full text-[11px] underline text-center cursor-pointer"
              style={{ color: 'var(--accent-emerald-bright)' }}
            >
              Open custom-builds downloads release
            </button>
          </div>

          {/* 3. Collapsible JSON Preview */}
          <div className="pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between">
              <button
                onClick={() => setShowJson((s) => !s)}
                className="text-xs font-semibold cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                {showJson ? '▼' : '▶'} Recipe JSON
              </button>
              <div className="flex items-center gap-1.5">
                <button onClick={handleCopy} className="smedia-btn-secondary px-2 py-1 text-[11px] flex items-center gap-1 cursor-pointer">
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <button onClick={handleSaveFile} className="smedia-btn-secondary px-2 py-1 text-[11px] flex items-center gap-1 cursor-pointer">
                  <Download className="w-3 h-3" /> Save JSON
                </button>
              </div>
            </div>
            {showJson && (
              <pre
                className="overflow-auto rounded-xl p-3 text-[10.5px] font-mono leading-relaxed"
                style={{ background: 'var(--log-bg)', color: '#B7E4C7', maxHeight: '320px' }}
              >
                {jsonPreview}
              </pre>
            )}
          </div>
        </section>

        {/* Honest Clear Note about Server-Side App Features */}
        <section
          className="rounded-2xl p-4 border text-[11px] leading-relaxed space-y-1"
          style={{ background: 'var(--bg-raised)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
        >
          <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
            Quick note on customization
          </div>
          <div>
            Custom app name, custom logo, side-by-side ID, and every bundle patch work client-side on the APK. Server-side features (like live AI calls or server-tracked XP boost timers) cannot be altered by client patches.
          </div>
        </section>
      </div>
    </div>
  );
}
