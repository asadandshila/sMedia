import { useState } from 'react';
import { FolderOpen, GitBranch, RefreshCw, Save, Shield, Smartphone } from 'lucide-react';
import type { AdbDevice, PipelineConfig } from '../types';

interface SettingsViewProps {
  config: PipelineConfig;
  onSaveConfig: (next: PipelineConfig) => void;
  theme: 'dark' | 'light';
  onSetTheme: (theme: 'dark' | 'light') => void;
  adbDevices: AdbDevice[];
  onRefreshAdb: () => void;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

export function SettingsView({
  config,
  onSaveConfig,
  theme,
  onSetTheme,
  adbDevices,
  onRefreshAdb,
  onNotify,
}: SettingsViewProps) {
  const [repo, setRepo] = useState(config.repo);
  const [manifestUrl, setManifestUrl] = useState(config.manifestUrl);
  const [githubToken, setGithubToken] = useState(config.githubToken);

  const handleSave = () => {
    onSaveConfig({
      repo: repo.trim(),
      manifestUrl: manifestUrl.trim(),
      githubToken: githubToken.trim(),
    });
    onNotify('Pipeline configuration saved locally.');
  };

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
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
              placeholder="your-username/sMedia"
              className="smedia-input w-full px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              Optional GitHub PAT (to trigger builds &amp; push recipes)
            </label>
            <input
              type="password"
              value={githubToken}
              onChange={(e) => setGithubToken(e.target.value)}
              placeholder="ghp_... (stored locally only)"
              className="smedia-input w-full px-3 py-2 text-xs font-mono"
            />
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
          <li>Create a GitHub Release tagged <code>stock-apks</code> and upload authentic stock APKs named by package (e.g. <code>com.google.android.youtube.apk</code>).</li>
          <li>Enable <strong>Settings → Pages → GitHub Actions</strong> so <code>deploy-web.yml</code> publishes your standalone web app automatically.</li>
          <li><code>check-updates.yml</code> runs every 6 hours, detects new Morphe / ReVanced / MicroG releases, triggers <code>build-apks.yml</code>, publishes APKs to <code>builds-latest</code>, and updates all 3 clients automatically.</li>
        </ol>
      </section>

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
