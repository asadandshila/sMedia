import { useCallback, useEffect, useState } from 'react';
import { BundleDropModal } from './components/BundleDropModal';
import { Sidebar, TopBar, type NavTab } from './components/Shell';
import {
  inspectDroppedBundle,
  isSupportedBundleName,
  type InspectedBundle,
} from './services/bundleInspector';
import {
  fetchCommunityBundles,
  fetchManifest,
  loadPipelineConfig,
  savePipelineConfig,
} from './services/feed';
import type {
  AdbDevice,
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
    subtitle: 'Ready-built APKs organized by category & patcher — powered by GitHub Releases',
  },
  patchers: {
    title: 'Patchers & Bundles',
    subtitle: 'Universal Merged, Morphe, ReVanced, and 965+ community patch repositories',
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

  const [bundles, setBundles] = useState<CommunityBundle[]>([]);
  const [loadingBundles, setLoadingBundles] = useState(false);
  const [adbDevices, setAdbDevices] = useState<AdbDevice[]>([]);
  const [mergerPrefill, setMergerPrefill] = useState<MergerPrefill | null>(null);
  const [activeBundle, setActiveBundle] = useState<InspectedBundle | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [watchingDownloads, setWatchingDownloads] = useState(false);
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

  const loadBundles = useCallback(async (force = false) => {
    setLoadingBundles(true);
    try {
      const items = await fetchCommunityBundles(force);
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

  useEffect(() => {
    loadFeed(config, true);
    loadBundles(false);
    refreshAdb();
  }, [config, loadFeed, loadBundles, refreshAdb]);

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

  const meta = TAB_META[tab];

  return (
    <div className="h-screen w-screen flex overflow-hidden" style={{ background: 'var(--bg-canvas)' }}>
      <Sidebar
        activeTab={tab}
        onSelect={setTab}
        manifest={manifest}
        manifestSource={manifestSource}
        communityCount={bundles.length}
        adbDevices={adbDevices}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <TopBar
          title={meta.title}
          subtitle={meta.subtitle}
          syncing={syncing}
          onSync={() => loadFeed(config, false)}
          onOpenMerger={() => openMerger()}
        />

        <main className="flex-1 overflow-y-auto">
          {tab === 'apps' && (
            <AppsStoreView
              manifest={manifest}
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
              onRefreshBundles={() => loadBundles(true)}
              onAddToMerger={openMerger}
            />
          )}
          {tab === 'updates' && (
            <UpdatesView manifest={manifest} config={config} onNotify={notify} />
          )}
          {tab === 'merger' && (
            <UniversalMergerView prefill={mergerPrefill} config={config} onNotify={notify} />
          )}
          {tab === 'settings' && (
            <SettingsView
              config={config}
              onSaveConfig={handleSaveConfig}
              theme={theme}
              onSetTheme={setTheme}
              adbDevices={adbDevices}
              onRefreshAdb={refreshAdb}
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
