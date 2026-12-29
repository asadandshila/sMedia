import { useCallback, useEffect, useState } from 'react';
import { BundleDropModal } from './components/BundleDropModal';
import { Sidebar, TopBar, type NavTab } from './components/Shell';
import {
  inspectDroppedBundle,
  isSupportedBundleName,
  type InspectedBundle,
} from './services/bundleInspector';
import {
  catalogBundlesToCommunity,
  compareSemver,
  fetchAppsCatalog,
  fetchCommunityBundles,
  fetchManifest,
  loadPipelineConfig,
  openExternalUrl,
  savePipelineConfig,
  WEB_APP_VERSION,
} from './services/feed';
import type {
  AdbDevice,
  AppsCatalog,
  ClientUpdateStatus,
  CommunityBundle,
  MergerPrefill,
  PipelineConfig,
  SMediaManifest,
} from './types';
import { AppsStoreView } from './views/AppsStoreView';
import { PatchersView } from './views/PatchersView';
import { SettingsView } from './views/SettingsView';
import { UniversalMergerView } from './views/UniversalMergerView';
import { UpdatesView } from './views/UpdatesView';

const TAB_META: Record<NavTab, { title: string; subtitle: string }> = {
  apps: {
    title: 'Apps Store',
    subtitle: '2,570+ patchable apps & ready-built GitHub Release APKs across all categories',
  },
  patchers: {
    title: 'Patchers & Bundles',
    subtitle: 'Universal Merged, Morphe, ReVanced, and 970+ community patch repositories',
  },
  updates: {
    title: 'Updates & Pipelines',
    subtitle: 'Automated 6-hour update checks, GitHub Actions runs, and release changelog',
  },
  merger: {
    title: 'Universal Merger',
    subtitle: 'Combine multiple patch bundles into one automated conflict-safe build recipe',
  },
  settings: {
    title: 'Pipeline & Settings',
    subtitle: 'Connect your GitHub repository, optional PAT, ADB tools, and theme',
  },
};

export function App() {
  const [tab, setTab] = useState<NavTab>('apps');
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    localStorage.getItem('smedia-theme') === 'light' ? 'light' : 'dark'
  );
  const [config, setConfig] = useState<PipelineConfig>(() => loadPipelineConfig());
  const [manifest, setManifest] = useState<SMediaManifest | null>(null);
  const [manifestSource, setManifestSource] = useState('');
  const [syncing, setSyncing] = useState(false);

  const [catalog, setCatalog] = useState<AppsCatalog | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [bundles, setBundles] = useState<CommunityBundle[]>([]);
  const [loadingBundles, setLoadingBundles] = useState(false);
  const [adbDevices, setAdbDevices] = useState<AdbDevice[]>([]);
  const [mergerPrefill, setMergerPrefill] = useState<MergerPrefill | null>(null);
  const [activeBundle, setActiveBundle] = useState<InspectedBundle | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [watchingDownloads, setWatchingDownloads] = useState(false);
  const [appVersion, setAppVersion] = useState(WEB_APP_VERSION);
  const [isDesktopInstalled, setIsDesktopInstalled] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<ClientUpdateStatus | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'error' } | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('smedia-theme', theme);
  }, [theme]);

  const notify = useCallback((msg: string, tone: 'ok' | 'error' = 'ok') => {
    setToast({ msg, tone });
    setTimeout(() => setToast((curr) => (curr?.msg === msg ? null : curr)), 3800);
  }, []);

  const loadFeed = useCallback(
    async (cfg: PipelineConfig, silent = false) => {
      setSyncing(true);
      try {
        const res = await fetchManifest(cfg);
        setManifest(res.manifest);
        setManifestSource(res.source);
        if (!silent) notify(`Synced ${res.manifest.apps.length} apps from ${res.source}.`);
      } catch (err) {
        if (!silent) notify(err instanceof Error ? err.message : 'Feed sync failed', 'error');
      } finally {
        setSyncing(false);
      }
    },
    [notify]
  );

  const loadCatalog = useCallback(async (cfg: PipelineConfig, force = false) => {
    setLoadingCatalog(true);
    try {
      const cat = await fetchAppsCatalog(cfg, force);
      setCatalog(cat);
      setBundles((prev) => (prev.length >= cat.bundles.length ? prev : catalogBundlesToCommunity(cat)));
    } catch {
      // ignore offline
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  const loadBundles = useCallback(async () => {
    setLoadingBundles(true);
    try {
      const items = await fetchCommunityBundles();
      setBundles(items);
    } catch {
      // ignore offline
    } finally {
      setLoadingBundles(false);
    }
  }, []);

  const refreshAdb = useCallback(() => {
    if (!window.smediaDesktop?.adbDevices) return;
    window.smediaDesktop
      .adbDevices()
      .then((res) => setAdbDevices(res.devices || []))
      .catch(() => {});
  }, []);

  const checkForUpdates = useCallback(
    async (silent = false) => {
      setCheckingUpdate(true);
      try {
        if (window.smediaDesktop?.checkForUpdate) {
          const res = await window.smediaDesktop.checkForUpdate(config.repo);
          setUpdateStatus(res);
          if (!silent) {
            notify(
              res.updateAvailable
                ? `Update available: sMedia v${res.latestVersion} (current v${res.currentVersion})`
                : `You are up to date (v${res.currentVersion})`,
              res.error ? 'error' : 'ok'
            );
          }
          return;
        }
        const { manifest: latest } = await fetchManifest(config);
        const latestVer = latest.clients?.version || WEB_APP_VERSION;
        const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '') || 'asadandshila/sMedia';
        const status: ClientUpdateStatus = {
          currentVersion: WEB_APP_VERSION,
          latestVersion: latestVer,
          updateAvailable: compareSemver(latestVer, WEB_APP_VERSION) > 0,
          installerUrl: latest.clients?.windowsInstallerUrl || `https://github.com/${cleanRepo}/releases/download/clients-latest/sMedia-Setup.exe`,
          portableUrl: latest.clients?.windowsPortableUrl || `https://github.com/${cleanRepo}/releases/download/clients-latest/sMedia.exe`,
          androidApkUrl: latest.clients?.androidApkUrl || `https://github.com/${cleanRepo}/releases/download/clients-latest/sMedia.apk`,
          releaseUrl: latest.clients?.releaseUrl || `https://github.com/${cleanRepo}/releases/tag/clients-latest`,
          checkedAt: new Date().toISOString(),
          source: 'manifest',
        };
        setUpdateStatus(status);
        if (!silent) {
          notify(
            status.updateAvailable
              ? `Newer client available: v${status.latestVersion}`
              : `Web app is up to date (v${status.currentVersion})`
          );
        }
      } catch (err) {
        if (!silent) notify(err instanceof Error ? err.message : 'Update check failed', 'error');
      } finally {
        setCheckingUpdate(false);
      }
    },
    [config, notify]
  );

  const handleInstallUpdate = useCallback(async () => {
    const url = updateStatus?.installerUrl;
    if (!url) return;
    if (!window.smediaDesktop?.downloadAndInstallUpdate) {
      openExternalUrl(url);
      return;
    }
    setUpdateProgress(1);
    try {
      await window.smediaDesktop.downloadAndInstallUpdate(url);
      notify('Launching sMedia installer...');
    } catch (err) {
      setUpdateProgress(null);
      notify(err instanceof Error ? err.message : 'Update download failed', 'error');
    }
  }, [notify, updateStatus]);

  useEffect(() => {
    if (window.smediaDesktop?.getAppInfo) {
      window.smediaDesktop
        .getAppInfo()
        .then((info) => {
          setAppVersion(info.version || WEB_APP_VERSION);
          setIsDesktopInstalled(Boolean(info.isInstalled));
        })
        .catch(() => {});
    }
    loadFeed(config, true);
    loadCatalog(config, false);
    refreshAdb();
    checkForUpdates(true);
  }, [config, loadFeed, loadCatalog, refreshAdb, checkForUpdates]);

  // Support deep-link URL prefill from Android/shared links (?tab=merger&pkg=...&name=...&bundles=...)
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('tab') === 'merger' || params.get('pkg')) {
        const pkg = params.get('pkg') || undefined;
        const name = params.get('name') || undefined;
        const cat = params.get('category') || undefined;
        const icon = params.get('icon') || undefined;
        const bundlesParam = params.get('bundles');
        setMergerPrefill({
          packageName: pkg,
          appName: name,
          category: cat,
          iconUrl: icon,
          bundles: bundlesParam ? bundlesParam.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        });
        setTab('merger');
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!window.smediaDesktop?.onUpdateProgress) return;
    return window.smediaDesktop.onUpdateProgress((ev) => setUpdateProgress(ev.percent));
  }, []);

  useEffect(() => {
    if (!window.smediaDesktop?.onOpenUpdateCheck) return;
    return window.smediaDesktop.onOpenUpdateCheck(() => {
      setTab('settings');
      checkForUpdates(false);
    });
  }, [checkForUpdates]);

  // Global drag-and-drop for .apk / .apkm / .apks / .xapk
  useEffect(() => {
    let depth = 0;
    const onDragEnter = (e: DragEvent) => {
      e.preventDefault();
      depth += 1;
      setIsDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) setIsDragging(false);
    };
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setIsDragging(false);
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (!isSupportedBundleName(file.name)) {
        notify('Drop a .apk, .apkm, .apks, or .xapk bundle file.', 'error');
        return;
      }
      const desktopPath = window.smediaDesktop?.getDroppedFilePath
        ? window.smediaDesktop.getDroppedFilePath(file)
        : undefined;
      if (desktopPath && window.smediaDesktop?.inspectBundlePath) {
        const inspected = await window.smediaDesktop.inspectBundlePath(desktopPath);
        setActiveBundle(inspected);
        return;
      }
      const inspected = await inspectDroppedBundle(file, desktopPath);
      setActiveBundle(inspected);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [notify]);

  // Desktop Downloads Folder Auto-Watch
  useEffect(() => {
    if (!window.smediaDesktop?.onDownloadDetected) return;
    return window.smediaDesktop.onDownloadDetected((bundle) => {
      setActiveBundle(bundle);
      notify(`Detected new download: ${bundle.appName} (.${bundle.format})`);
    });
  }, [notify]);

  const handleToggleWatch = async () => {
    if (!window.smediaDesktop?.setDownloadsWatch) return;
    const next = !watchingDownloads;
    const res = await window.smediaDesktop.setDownloadsWatch(next);
    setWatchingDownloads(res.watching);
    notify(res.watching ? `Watching ${res.dir} for new APK bundles` : 'Downloads watcher paused');
  };

  const handleSaveConfig = (next: PipelineConfig) => {
    savePipelineConfig(next);
    setConfig(next);
  };

  const openMerger = (prefill?: MergerPrefill) => {
    setMergerPrefill(prefill || null);
    setTab('merger');
  };

  const totalAppsCount = (() => {
    const seen = new Set((manifest?.apps || []).map((a) => a.packageName.toLowerCase()));
    let count = seen.size;
    for (const c of catalog?.apps || []) {
      if (!seen.has(c.p.toLowerCase())) count += 1;
    }
    return count;
  })();

  const meta = TAB_META[tab];

  return (
    <div className="h-screen w-screen flex overflow-hidden" style={{ background: 'var(--bg-canvas)' }}>
      <Sidebar
        activeTab={tab}
        onSelect={setTab}
        manifest={manifest}
        manifestSource={manifestSource}
        totalAppsCount={totalAppsCount}
        communityCount={bundles.length || catalog?.totalBundles || 0}
        adbDevices={adbDevices}
        appVersion={appVersion}
        updateAvailable={Boolean(updateStatus?.updateAvailable)}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <TopBar
          title={meta.title}
          subtitle={meta.subtitle}
          syncing={syncing || loadingCatalog}
          onSync={() => {
            loadFeed(config, false);
            loadCatalog(config, true);
          }}
          onOpenMerger={() => openMerger()}
        />

        {updateStatus?.updateAvailable && (
          <div
            className="px-6 py-2 flex items-center justify-between gap-3 text-xs border-b shrink-0"
            style={{
              background: 'var(--accent-emerald-soft)',
              borderColor: 'var(--accent-emerald)',
              color: 'var(--text-primary)',
            }}
          >
            <span>
              sMedia <strong>v{updateStatus.latestVersion}</strong> is available (you are on v{updateStatus.currentVersion}).
            </span>
            <button
              onClick={handleInstallUpdate}
              disabled={updateProgress !== null}
              className="smedia-btn-primary px-3 py-1 text-[11px] cursor-pointer"
            >
              {updateProgress !== null
                ? `Downloading ${updateProgress}%`
                : window.smediaDesktop?.isDesktop
                  ? 'Download & Install Update'
                  : 'Download Update'}
            </button>
          </div>
        )}

        <main className="flex-1 overflow-y-auto">
          {tab === 'apps' && (
            <AppsStoreView
              manifest={manifest}
              catalog={catalog}
              loadingCatalog={loadingCatalog}
              adbDevices={adbDevices}
              watchingDownloads={watchingDownloads}
              onToggleWatch={handleToggleWatch}
              onBundleLoaded={setActiveBundle}
              onOpenMerger={openMerger}
              onOpenSettings={() => setTab('settings')}
              onNotify={notify}
            />
          )}
          {tab === 'patchers' && (
            <PatchersView
              manifest={manifest}
              bundles={bundles}
              loadingBundles={loadingBundles}
              onRefreshBundles={() => loadBundles()}
              onAddToMerger={openMerger}
            />
          )}
          {tab === 'updates' && (
            <UpdatesView manifest={manifest} config={config} onNotify={notify} />
          )}
          {tab === 'merger' && (
            <UniversalMergerView
              prefill={mergerPrefill}
              config={config}
              adbDevices={adbDevices}
              onNotify={notify}
            />
          )}
          {tab === 'settings' && (
            <SettingsView
              config={config}
              onSaveConfig={handleSaveConfig}
              theme={theme}
              onSetTheme={setTheme}
              adbDevices={adbDevices}
              onRefreshAdb={refreshAdb}
              manifest={manifest}
              appVersion={appVersion}
              isDesktopInstalled={isDesktopInstalled}
              updateStatus={updateStatus}
              checkingUpdate={checkingUpdate}
              updateProgress={updateProgress}
              onCheckUpdate={() => checkForUpdates(false)}
              onInstallUpdate={handleInstallUpdate}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {isDragging && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-8 pointer-events-none"
          style={{ background: 'rgba(13, 17, 16, 0.82)', backdropFilter: 'blur(4px)' }}
        >
          <div
            className="w-full max-w-xl rounded-3xl border-2 border-dashed p-12 text-center space-y-2"
            style={{ borderColor: 'var(--accent-emerald-bright)', background: 'var(--accent-emerald-soft)' }}
          >
            <div className="text-xl font-bold" style={{ color: 'var(--accent-emerald-bright)' }}>
              Drop .apk, .apkm, .apks, or .xapk bundle
            </div>
            <div className="text-sm" style={{ color: 'var(--text-primary)' }}>
              Inspect splits, merge via APKEditor, install via ADB, or cache in GitHub stock-apks
            </div>
          </div>
        </div>
      )}

      <BundleDropModal
        bundle={activeBundle}
        onClose={() => setActiveBundle(null)}
        config={config}
        adbDevices={adbDevices}
        onOpenMerger={openMerger}
        onNotify={notify}
      />

      {toast && (
        <div
          role="status"
          className="fixed top-20 right-6 z-50 px-4 py-2.5 rounded-xl text-xs font-medium shadow-xl border"
          style={{
            background: toast.tone === 'error' ? '#36181A' : '#122A20',
            borderColor: toast.tone === 'error' ? 'var(--accent-danger)' : 'var(--accent-emerald)',
            color: toast.tone === 'error' ? '#FCA5A5' : '#86EFAC',
          }}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

export default App;
