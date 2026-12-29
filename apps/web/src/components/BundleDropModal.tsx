import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Combine,
  Loader2,
  Package,
  Smartphone,
  UploadCloud,
  Wrench,
  X,
} from 'lucide-react';
import type { InspectedBundle } from '../services/bundleInspector';
import { formatBytes, triggerBuildWorkflow, uploadStockBundleToGitHub } from '../services/feed';
import { toSMediaPackageName } from '../services/packageName';
import type { AdbDevice, MergerPrefill, PipelineConfig } from '../types';

interface BundleDropModalProps {
  bundle: InspectedBundle | null;
  onClose: () => void;
  config: PipelineConfig;
  adbDevices: AdbDevice[];
  onOpenMerger: (prefill: MergerPrefill) => void;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

const FORMAT_COLORS: Record<string, { bg: string; fg: string }> = {
  apk: { bg: 'var(--accent-emerald-soft)', fg: 'var(--accent-emerald-bright)' },
  apkm: { bg: 'var(--accent-amber-soft)', fg: 'var(--accent-amber)' },
  apks: { bg: 'var(--accent-plum-soft)', fg: 'var(--accent-plum)' },
  xapk: { bg: 'var(--accent-plum-soft)', fg: 'var(--accent-plum)' },
};

export function BundleDropModal({
  bundle,
  onClose,
  config,
  adbDevices,
  onOpenMerger,
  onNotify,
}: BundleDropModalProps) {
  const [uploading, setUploading] = useState(false);
  const [merging, setMerging] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [targetPkgName, setTargetPkgName] = useState(
    bundle ? toSMediaPackageName(bundle.appName || bundle.packageName) : 'smedia.app.com'
  );
  const [mergedPath, setMergedPath] = useState<string | null>(null);
  const [uploadedOk, setUploadedOk] = useState(false);

  useEffect(() => {
    if (bundle) {
      setTargetPkgName(toSMediaPackageName(bundle.appName || bundle.packageName));
      setMergedPath(null);
      setUploadedOk(false);
    }
  }, [bundle?.fileName]);

  if (!bundle) return null;

  const badge = FORMAT_COLORS[bundle.format] || FORMAT_COLORS.apk;
  const activeDevice = adbDevices.find((d) => d.state === 'device');
  const isSplit = bundle.format !== 'apk';

  const handleUploadAndBuild = async () => {
    setUploading(true);
    try {
      let payload: Uint8Array | File | null = bundle.file || null;
      if (!payload && bundle.filePath && window.smediaDesktop?.readBundleBytes) {
        payload = await window.smediaDesktop.readBundleBytes(bundle.filePath);
      }
      if (!payload) {
        throw new Error('Could not read bundle bytes for upload.');
      }
      const pkg =
        bundle.packageName && bundle.packageName !== 'unknown.package'
          ? bundle.packageName
          : bundle.fileName.replace(/\.(apk|apkm|apks|xapk)$/i, '');
      const assetName = `${pkg}.${bundle.format}`;
      await uploadStockBundleToGitHub(config, payload, assetName);
      setUploadedOk(true);
      onNotify(`Cached ${assetName} in GitHub "stock-apks" vault!`);

      // Auto-trigger build pipeline
      await triggerBuildWorkflow(config, { app_filter: pkg, force_rebuild: true });
      onNotify(`Triggered automated build for ${bundle.appName}!`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Upload/build failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleMergeLocally = async () => {
    if (!bundle.filePath || !window.smediaDesktop?.mergeBundle) return;
    setMerging(true);
    try {
      const res = await window.smediaDesktop.mergeBundle(bundle.filePath);
      setMergedPath(res.mergedPath);
      onNotify(`Merged .${bundle.format} into universal APK via APKEditor ${res.version}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Merge failed', 'error');
    } finally {
      setMerging(false);
    }
  };

  const handleCloneLocally = async () => {
    if (!bundle.filePath || !window.smediaDesktop?.cloneBundlePackage) return;
    const cleanPkg = targetPkgName.trim() || toSMediaPackageName(bundle.appName);
    setCloning(true);
    try {
      const res = await window.smediaDesktop.cloneBundlePackage({
        filePath: mergedPath || bundle.filePath,
        targetPackageName: cleanPkg,
      });
      setMergedPath(res.clonedPath);
      onNotify(`Cloned side-by-side APK as ${res.packageName}!`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Clone failed', 'error');
    } finally {
      setCloning(false);
    }
  };

  const handleInstallAdb = async () => {
    if (!activeDevice || !window.smediaDesktop) return;
    const targetPath = mergedPath || bundle.filePath;
    if (!targetPath) {
      onNotify('Local file path unavailable for ADB install.', 'error');
      return;
    }
    setInstalling(true);
    try {
      const res = await window.smediaDesktop.adbInstallBundle({
        serial: activeDevice.serial,
        filePath: targetPath,
      });
      onNotify(
        res.ok ? `Installed ${bundle.appName} to ${activeDevice.model}` : `ADB error: ${res.output}`,
        res.ok ? 'ok' : 'error'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'ADB install failed', 'error');
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.65)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border p-6 space-y-5 shadow-2xl"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: badge.bg, color: badge.fg }}
            >
              <Package className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                  {bundle.appName}
                </h3>
                <span
                  className="text-[10.5px] font-mono font-bold uppercase px-2 py-0.5 rounded-md"
                  style={{ background: badge.bg, color: badge.fg }}
                >
                  {bundle.format}
                </span>
              </div>
              <div className="text-xs font-mono truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {bundle.packageName}
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg cursor-pointer"
            style={{ background: 'var(--bg-raised)', color: 'var(--text-muted)' }}
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Details */}
        <div className="smedia-raised rounded-xl p-3.5 grid grid-cols-2 gap-2.5 text-xs">
          <div>
            <span style={{ color: 'var(--text-muted)' }}>Version</span>
            <div className="font-mono font-medium mt-0.5" style={{ color: 'var(--text-primary)' }}>
              {bundle.versionName}
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)' }}>File size</span>
            <div className="font-mono font-medium mt-0.5" style={{ color: 'var(--text-primary)' }}>
              {formatBytes(bundle.fileSize)}
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)' }}>Bundle contents</span>
            <div className="font-medium mt-0.5" style={{ color: 'var(--text-primary)' }}>
              {isSplit
                ? `${bundle.splitCount || '?'} split APKs (APKEditor ready)`
                : 'Standalone universal APK'}
            </div>
          </div>
          <div>
            <span style={{ color: 'var(--text-muted)' }}>ABIs</span>
            <div className="font-mono mt-0.5 truncate" style={{ color: 'var(--text-primary)' }}>
              {bundle.abis.length > 0 ? bundle.abis.join(', ') : 'Auto-detect'}
            </div>
          </div>
        </div>

        {mergedPath && (
          <div
            className="rounded-xl p-3 text-xs flex items-center gap-2 border"
            style={{ background: 'var(--accent-emerald-soft)', borderColor: 'var(--accent-emerald)', color: 'var(--accent-emerald-bright)' }}
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate font-mono">{mergedPath}</span>
          </div>
        )}

        {/* Side-by-side target package name */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium" style={{ color: 'var(--accent-emerald-bright)' }}>
            Side-by-side package name (installs alongside original)
          </label>
          <input
            value={targetPkgName}
            onChange={(e) => setTargetPkgName(e.target.value)}
            placeholder="smedia.youtube.com"
            className="smedia-input w-full px-3 py-2 text-xs font-mono"
          />
        </div>

        {/* Actions */}
        <div className="space-y-2.5">
          {window.smediaDesktop?.isDesktop && bundle.filePath && (
            <button
              onClick={handleCloneLocally}
              disabled={cloning}
              className="smedia-btn-secondary w-full py-2 text-xs flex items-center justify-center gap-2 cursor-pointer"
              style={{ borderColor: 'var(--accent-emerald)', color: 'var(--accent-emerald-bright)' }}
            >
              {cloning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Package className="w-3.5 h-3.5" />}
              {cloning ? `Cloning as ${targetPkgName}...` : `Clone side-by-side as ${targetPkgName}`}
            </button>
          )}
          <button
            onClick={handleUploadAndBuild}
            disabled={uploading || !config.githubToken.trim()}
            className="smedia-btn-primary w-full py-2.5 text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : uploadedOk ? (
              <CheckCircle2 className="w-4 h-4" />
            ) : (
              <UploadCloud className="w-4 h-4" />
            )}
            {uploading
              ? 'Uploading to stock-apks & triggering CI...'
              : uploadedOk
                ? 'Cached in GitHub stock-apks — Triggered build!'
                : config.githubToken.trim()
                  ? 'Cache in GitHub stock-apks & Trigger Build'
                  : 'Add GitHub PAT in Settings to upload to stock-apks'}
          </button>
          {!config.githubToken.trim() && (
            <div className="text-[11px] text-center" style={{ color: 'var(--text-muted)' }}>
              Tip: CI already auto-fetches official stock APKs via <code>apkeep</code> — you only need a PAT to override with a custom bundle.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {window.smediaDesktop?.isDesktop && bundle.filePath && isSplit && (
              <button
                onClick={handleMergeLocally}
                disabled={merging}
                className="smedia-btn-secondary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {merging ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wrench className="w-3.5 h-3.5" />}
                {merging ? 'Merging...' : 'Merge to .apk'}
              </button>
            )}

            {window.smediaDesktop?.isDesktop && bundle.filePath && (
              <button
                onClick={handleInstallAdb}
                disabled={installing || !activeDevice}
                className="smedia-btn-secondary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                title={activeDevice ? `Install to ${activeDevice.model}` : 'Connect ADB device first'}
              >
                {installing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Smartphone className="w-3.5 h-3.5" />}
                {activeDevice ? `Install to ${activeDevice.model}` : 'Install via ADB'}
              </button>
            )}

            <button
              onClick={() => {
                onOpenMerger({
                  appName: bundle.appName,
                  packageName: bundle.packageName !== 'unknown.package' ? bundle.packageName : '',
                });
                onClose();
              }}
              className="smedia-btn-secondary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer sm:col-span-2"
            >
              <Combine className="w-3.5 h-3.5" /> Open in Universal Merger
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
