import React from 'react';
import {
  BellRing,
  Combine,
  Layers,
  LayoutGrid,
  Moon,
  RefreshCw,
  Settings,
  Smartphone,
  Sun,
} from 'lucide-react';
import type { AdbDevice, SMediaManifest } from '../types';

export type NavTab = 'apps' | 'patchers' | 'updates' | 'merger' | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  manifest: SMediaManifest | null;
  manifestSource: string;
  totalAppsCount: number;
  communityCount: number;
  adbDevices: AdbDevice[];
  appVersion: string;
  updateAvailable: boolean;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'apps', label: 'Apps', icon: LayoutGrid },
  { id: 'patchers', label: 'Patchers', icon: Layers },
  { id: 'updates', label: 'Updates', icon: BellRing },
  { id: 'merger', label: 'Universal Merger', icon: Combine },
  { id: 'settings', label: 'Pipeline & Settings', icon: Settings },
];

export function Sidebar({
  activeTab,
  onSelect,
  manifest,
  manifestSource,
  totalAppsCount,
  communityCount,
  adbDevices,
  appVersion,
  updateAvailable,
  theme,
  onToggleTheme,
}: SidebarProps) {
  const readyCount = (manifest?.apps || []).reduce(
    (sum, a) => sum + a.variants.filter((v) => v.status === 'ready').length,
    0
  );

  return (
    <aside
      className="w-60 shrink-0 flex flex-col border-r h-full select-none"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Brand Header */}
      <div className="px-4 pt-5 pb-4 flex items-center gap-3">
        <img
          src="./logo.png"
          alt="sMedia"
          className="w-10 h-10 rounded-xl object-contain shrink-0"
          style={{ background: 'var(--bg-raised)', padding: '3px', border: '1px solid var(--border-subtle)' }}
        />
        <div className="min-w-0">
          <div className="text-lg font-bold tracking-tight leading-tight" style={{ color: 'var(--text-primary)' }}>
            sMedia
          </div>
          <div className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
            APK Store &amp; CI Pipeline
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="px-2.5 flex-1 space-y-1">
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              onClick={() => onSelect(id)}
              className="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer"
              style={{
                background: active ? 'var(--accent-emerald-soft)' : 'transparent',
                color: active ? 'var(--accent-emerald-bright)' : 'var(--text-secondary)',
              }}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-[18px] h-[18px] shrink-0" />
                <span className="truncate">{label}</span>
              </span>
              {id === 'apps' && readyCount > 0 && (
                <span
                  className="text-[11px] font-semibold px-1.5 py-0.5 rounded-md tabular-nums"
                  style={{ background: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald-bright)' }}
                >
                  {readyCount}
                </span>
              )}
              {id === 'patchers' && communityCount > 0 && (
                <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {communityCount}
                </span>
              )}
              {id === 'updates' && manifest && manifest.updates.length > 0 && (
                <span
                  className="text-[11px] font-semibold px-1.5 py-0.5 rounded-md tabular-nums"
                  style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}
                >
                  {manifest.updates.length}
                </span>
              )}
              {id === 'settings' && updateAvailable && (
                <span
                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md"
                  style={{ background: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald-bright)' }}
                >
                  New
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Feed Status Footer */}
      <div className="p-3 m-2.5 rounded-xl space-y-2" style={{ background: 'var(--bg-raised)', border: '1px solid var(--border-subtle)' }}>
        <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
          Feed: {manifestSource || 'Loading...'}
        </div>
        <div className="flex items-center justify-between text-[11px]">
          <span style={{ color: 'var(--text-muted)' }}>Apps indexed</span>
          <span className="font-semibold tabular-nums" style={{ color: 'var(--accent-emerald-bright)' }}>
            {totalAppsCount.toLocaleString()}
          </span>
        </div>
        {window.smediaDesktop?.isDesktop && (
          <div className="flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
              <Smartphone className="w-3 h-3" /> ADB
            </span>
            <span className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              {adbDevices.length}
            </span>
          </div>
        )}
      </div>

      {/* Theme Toggle & Edition */}
      <div className="px-3 pb-3 flex items-center justify-between">
        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {window.smediaDesktop?.isDesktop ? `Desktop v${appVersion}` : `Web App v${appVersion}`}
        </span>
        <button
          onClick={onToggleTheme}
          className="p-2 rounded-lg transition-colors cursor-pointer"
          style={{ color: 'var(--text-secondary)', background: 'var(--bg-raised)' }}
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          aria-label="Toggle theme"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>
    </aside>
  );
}

interface TopBarProps {
  title: string;
  subtitle: string;
  syncing: boolean;
  onSync: () => void;
  onOpenMerger: () => void;
}

export function TopBar({ title, subtitle, syncing, onSync, onOpenMerger }: TopBarProps) {
  return (
    <header
      className="h-16 px-6 flex items-center justify-between gap-4 border-b shrink-0"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div className="min-w-0">
        <h1 className="text-lg font-semibold leading-tight truncate" style={{ color: 'var(--text-primary)' }}>
          {title}
        </h1>
        <p className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
          {subtitle}
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={onSync}
          disabled={syncing}
          className="smedia-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? 'Syncing...' : 'Refresh feed'}
        </button>
        <button
          onClick={onOpenMerger}
          className="smedia-btn-primary px-3.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
        >
          <Combine className="w-3.5 h-3.5" />
          Build universal recipe
        </button>
      </div>
    </header>
  );
}
