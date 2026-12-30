import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  HardDrive,
  Loader2,
  RefreshCw,
  Save,
  Shield,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { formatBytes, formatRelativeTime, openExternalUrl } from '../services/feed';
import type { AdbDevice, CacheStats, ClientUpdateStatus, HardwareInfo, PipelineConfig, SMediaManifest } from '../types';

interface SettingsViewProps {
  config: PipelineConfig;
  onSaveConfig: (next: PipelineConfig) => void;
  theme: 'dark' | 'light';
  onSetTheme: (theme: 'dark' | 'light') => void;
  adbDevices: AdbDevice[];
  onRefreshAdb: () => void;
  manifest: SMediaManifest | null;
  appVersion: string;
  isDesktopInstalled: boolean;
  updateStatus: ClientUpdateStatus | null;
  checkingUpdate: boolean;
  updateProgress: number | null;
  onCheckUpdate: () => void;
  onInstallUpdate: () => void;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

export function SettingsView({
  config,
  onSaveConfig,
  theme,
  onSetTheme,
  adbDevices,
  onRefreshAdb,
  manifest,
  appVersion,
  isDesktopInstalled,
  updateStatus,
  checkingUpdate,
  updateProgress,
  onCheckUpdate,
  onInstallUpdate,
  onNotify,
}: SettingsViewProps) {
  const [repo, setRepo] = useState(config.repo);
  const [manifestUrl, setManifestUrl] = useState(config.manifestUrl);
  const [githubToken, setGithubToken] = useState(config.githubToken);
  const [hwInfo, setHwInfo] = useState<HardwareInfo | null>(null);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [clearingCache, setClearingCache] = useState<string | null>(null);

  const loadDesktopPerf = () => {
    if (!window.smediaDesktop?.getHardwareInfo) return;
    window.smediaDesktop.getHardwareInfo().then(setHwInfo).catch(() => {});
    window.smediaDesktop.getCacheStats?.().then(setCacheStats).catch(() => {});
  };

  useEffect(() => {
    loadDesktopPerf();
  }, []);

  const handleClearCache = async (scope: 'work' | 'stock') => {
    if (!window.smediaDesktop?.clearCache) return;
    setClearingCache(scope);
    try {
      const next = await window.smediaDesktop.clearCache(scope);
      setCacheStats(next);
      onNotify(scope === 'work' ? 'Cleared temporary work files.' : 'Cleared cached stock APKs.');
    } finally {
      setClearingCache(null);
    }
  };

  const handleSave = () => {
    onSaveConfig({
      repo: repo.trim(),
      manifestUrl: manifestUrl.trim(),
      githubToken: githubToken.trim(),
    });
    onNotify('Pipeline configuration saved locally.');
  };

  const cleanRepo = config.repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '') || 'asadandshila/sMedia';
  const installerUrl =
    updateStatus?.installerUrl ||
    manifest?.clients?.windowsInstallerUrl ||
    `https://github.com/${cleanRepo}/releases/download/clients-latest/sMedia-Setup.exe`;
  const portableUrl =
    updateStatus?.portableUrl ||
    manifest?.clients?.windowsPortableUrl ||
    `https://github.com/${cleanRepo}/releases/download/clients-latest/sMedia.exe`;
  const androidApkUrl =
    updateStatus?.androidApkUrl ||
    manifest?.clients?.androidApkUrl ||
    `https://github.com/${cleanRepo}/releases/download/clients-latest/sMedia.apk`;

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
      {/* App Updates & Standalone Downloads */}
      <section className="smedia-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CheckCircle2
                className="w-4 h-4"
                style={{ color: updateStatus?.updateAvailable ? 'var(--accent-amber)' : 'var(--accent-emerald-bright)' }}
              />
              <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                sMedia app updates &amp; downloads
              </h2>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Current version: <span className="font-mono">v{appVersion}</span>
              {window.smediaDesktop?.isDesktop && (
                <span> · {isDesktopInstalled ? 'Installed Windows App' : 'Portable Mode'}</span>
              )}
              {updateStatus && (
                <>
                  {' '}· Latest: <span className="font-mono">v{updateStatus.latestVersion}</span>
                  {' '}· Checked {formatRelativeTime(updateStatus.checkedAt)}
                </>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={onCheckUpdate}
              disabled={checkingUpdate}
              className="smedia-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
              {checkingUpdate ? 'Checking...' : 'Check for updates'}
            </button>
            {updateStatus?.updateAvailable && (
              <button
                onClick={window.smediaDesktop?.isDesktop ? onInstallUpdate : () => openExternalUrl(installerUrl)}
                disabled={updateProgress !== null}
                className="smedia-btn-primary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                {updateProgress !== null ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {updateProgress !== null
                  ? `Downloading ${updateProgress}%`
                  : window.smediaDesktop?.isDesktop
                    ? `Install v${updateStatus.latestVersion}`
                    : `Download v${updateStatus.latestVersion}`}
              </button>
            )}
          </div>
        </div>

        {updateProgress !== null && (
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-raised)' }}>
            <div
              className="h-full transition-all duration-200"
              style={{ width: `${Math.max(3, updateProgress)}%`, background: 'var(--accent-emerald-bright)' }}
            />
          </div>
        )}

        {updateStatus?.error && (
          <div className="text-xs" style={{ color: 'var(--accent-amber)' }}>
            Update check note: {updateStatus.error}
          </div>
        )}

        <div className="flex flex-wrap gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button
            onClick={() => openExternalUrl(installerUrl)}
            className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> Windows Installer (sMedia-Setup.exe)
          </button>
          <button
            onClick={() => openExternalUrl(portableUrl)}
            className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Windows Portable (sMedia.exe)
          </button>
          <button
            onClick={() => openExternalUrl(androidApkUrl)}
            className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5" /> Android APK (sMedia.apk)
          </button>
        </div>
      </section>

      {/* GitHub Pipeline Connection */}
      <section className="smedia-surface rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <GitBranch className="w-4 h-4" style={{ color: 'var(--accent-emerald-bright)' }} />
          <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
            GitHub Actions feed connection
          </h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              GitHub Repository (owner/repo)
            </label>
            <input
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="asadandshila/sMedia"
              className="smedia-input w-full px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Optional GitHub PAT (1-click pushes &amp; stock uploads)
            </label>
            <input
              type="password"
              value={githubToken}
              onChange={(e) => setGithubToken(e.target.value)}
              placeholder="github_pat_... (stored locally only)"
              className="smedia-input w-full px-3 py-2 text-xs font-mono"
            />
            <button
              type="button"
              onClick={() => openExternalUrl('https://github.com/settings/personal-access-tokens/new')}
              className="text-[11px] mt-1 underline cursor-pointer"
              style={{ color: 'var(--accent-emerald-bright)' }}
            >
              Create fine-grained token (Contents: R/W + Actions: R/W)
            </button>
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Custom smedia-manifest.json URL override (optional)
            </label>
            <input
              value={manifestUrl}
              onChange={(e) => setManifestUrl(e.target.value)}
              placeholder="Leave blank to load from your GitHub repo or bundled feed"
              className="smedia-input w-full px-3 py-2 text-xs font-mono"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button onClick={handleSave} className="smedia-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer">
            <Save className="w-3.5 h-3.5" /> Save &amp; reload feed
          </button>
        </div>
      </section>

      {/* Automated Setup Checklist */}
      <section className="smedia-surface rounded-2xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4" style={{ color: 'var(--accent-amber)' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            One-time GitHub Actions setup checklist
          </h3>
        </div>
        <ol className="space-y-2 text-xs leading-relaxed list-decimal list-inside" style={{ color: 'var(--text-secondary)' }}>
          <li>Push this repository to your GitHub account (public or private) and update <code>pipeline/build-matrix.json</code> with your <code>owner/repo</code>.</li>
          <li>Add repository secrets (optional for consistent signing): <code>KEYSTORE_BASE64</code>, <code>KEYSTORE_PASSWORD</code>, <code>KEY_ALIAS</code>, <code>KEY_PASSWORD</code>.</li>
          <li><strong>Automatic stock APKs:</strong> GitHub Actions now auto-fetches stock APKs via <code>EFForg/apkeep</code> and verifies official publisher SHA-256 certificates automatically. Uploading to <code>stock-apks</code> is only needed if you want to pin a custom bundle.</li>
          <li>Enable <strong>Settings → Pages → GitHub Actions</strong> so <code>deploy-web.yml</code> publishes your standalone web app automatically.</li>
          <li><code>check-updates.yml</code> runs every 6 hours, detects new Morphe / community patcher / MicroG releases, triggers <code>build-apks.yml</code>, publishes APKs to <code>builds-latest</code>, and updates all 3 clients automatically.</li>
        </ol>
      </section>

      {/* Desktop-only Hardware Acceleration, Parallelism & Cache */}
      {window.smediaDesktop?.isDesktop && (
        <section className="smedia-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4" style={{ color: 'var(--accent-emerald-bright)' }} />
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Hardware acceleration, parallelism &amp; cache
              </h3>
            </div>
            <button onClick={loadDesktopPerf} className="smedia-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer">
              <RefreshCw className="w-3 h-3" /> Refresh
            </button>
          </div>
          {hwInfo && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="smedia-raised rounded-xl p-3 border" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>CPU / JVM GC Threads</div>
                <div className="font-semibold truncate mt-0.5" style={{ color: 'var(--text-primary)' }}>
                  {hwInfo.cpuCores} threads · {hwInfo.recommendedParallelDownloads}x downloads
                </div>
                <div className="text-[10.5px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>{hwInfo.cpuModel}</div>
              </div>
              <div className="smedia-raised rounded-xl p-3 border" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>System RAM</div>
                <div className="font-semibold mt-0.5 tabular-nums" style={{ color: 'var(--text-primary)' }}>
                  {formatBytes(hwInfo.freeMemBytes)} free / {formatBytes(hwInfo.totalMemBytes)}
                </div>
                <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>Adaptive G1GC heap enabled</div>
              </div>
              <div className="smedia-raised rounded-xl p-3 border" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>GPU UI Rasterization</div>
                <div
                  className="font-semibold mt-0.5"
                  style={{
                    color: String(hwInfo.gpuStatus?.gpu_compositing || hwInfo.gpuStatus?.rasterization || '').includes('enabled')
                      ? 'var(--accent-emerald-bright)'
                      : 'var(--accent-amber)',
                  }}
                >
                  {hwInfo.gpuStatus?.gpu_compositing || hwInfo.gpuStatus?.rasterization || 'Auto'}
                </div>
                <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>Zero-copy UI; patching runs on CPU/JVM</div>
              </div>
            </div>
          )}
          {cacheStats && (
            <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-medium flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                  <HardDrive className="w-3.5 h-3.5" /> Pipeline cache breakdown
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => void handleClearCache('work')}
                    disabled={clearingCache !== null}
                    className="smedia-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3 h-3" /> Clear Temp Work
                  </button>
                  <button
                    onClick={() => void handleClearCache('stock')}
                    disabled={clearingCache !== null}
                    className="smedia-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3 h-3" /> Clear Stock Cache
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] tabular-nums">
                {[
                  { label: 'Stock APKs', stat: cacheStats.stock },
                  { label: 'Bundles', stat: cacheStats.bundles },
                  { label: 'Engines/Tools', stat: cacheStats.enginesTools },
                  { label: 'Temp Work', stat: cacheStats.work },
                  { label: 'Custom Builds', stat: cacheStats.customBuilds },
                ].map((row) => (
                  <div key={row.label} className="smedia-raised rounded-lg p-2.5 border" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div style={{ color: 'var(--text-muted)' }}>{row.label}</div>
                    <div className="font-semibold mt-0.5" style={{ color: 'var(--text-primary)' }}>
                      {formatBytes(row.stat.bytes)}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{row.stat.files} file(s)</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Desktop-only ADB & Downloads */}
      {window.smediaDesktop?.isDesktop && (
        <section className="smedia-surface rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Smartphone className="w-4 h-4" style={{ color: 'var(--accent-plum)' }} />
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Desktop ADB &amp; Downloads
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => window.smediaDesktop?.openDownloadsDir()}
                className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" /> Open downloads
              </button>
              <button onClick={onRefreshAdb} className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer">
                <RefreshCw className="w-3.5 h-3.5" /> Refresh ADB
              </button>
            </div>
          </div>
          {adbDevices.length === 0 ? (
            <div className="smedia-raised rounded-xl p-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              No USB ADB devices connected. Connect an Android device with USB Debugging enabled to push downloaded GitHub Release APKs directly.
            </div>
          ) : (
            <div className="space-y-2">
              {adbDevices.map((d) => (
                <div key={d.serial} className="smedia-raised rounded-xl p-3 flex items-center justify-between text-xs">
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {d.model} <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>({d.serial})</span>
                  </span>
                  <span style={{ color: 'var(--accent-emerald-bright)' }}>{d.state}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Theme Switcher */}
      <section className="smedia-surface rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Appearance
        </h3>
        <div className="flex gap-2 max-w-md">
          <button
            onClick={() => onSetTheme('dark')}
            className="flex-1 py-2 text-xs font-medium rounded-xl border cursor-pointer"
            style={{
              background: theme === 'dark' ? 'var(--accent-emerald-soft)' : 'var(--bg-raised)',
              borderColor: theme === 'dark' ? 'var(--accent-emerald)' : 'var(--border-subtle)',
              color: theme === 'dark' ? 'var(--accent-emerald-bright)' : 'var(--text-secondary)',
            }}
          >
            Botanical Obsidian (Dark)
          </button>
          <button
            onClick={() => onSetTheme('light')}
            className="flex-1 py-2 text-xs font-medium rounded-xl border cursor-pointer"
            style={{
              background: theme === 'light' ? 'var(--accent-emerald-soft)' : 'var(--bg-raised)',
              borderColor: theme === 'light' ? 'var(--accent-emerald)' : 'var(--border-subtle)',
              color: theme === 'light' ? 'var(--accent-emerald-bright)' : 'var(--text-secondary)',
            }}
          >
            Porcelain Sage (Light)
          </button>
        </div>
      </section>
    </div>
  );
}
