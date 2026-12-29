import { useRef, useState } from 'react';
import {
  DownloadCloud,
  ExternalLink,
  FolderUp,
  Link2,
  Loader2,
  Radio,
} from 'lucide-react';
import {
  detectBundleFormat,
  inspectDroppedBundle,
  parseStoreLink,
  type InspectedBundle,
} from '../services/bundleInspector';
import { openExternalUrl } from '../services/feed';

interface LinkAutoLoaderBarProps {
  watchingDownloads: boolean;
  onToggleWatch: () => void;
  onBundleLoaded: (bundle: InspectedBundle) => void;
  onNotify: (msg: string, tone?: 'ok' | 'error') => void;
}

export function LinkAutoLoaderBar({
  watchingDownloads,
  onToggleWatch,
  onBundleLoaded,
  onNotify,
}: LinkAutoLoaderBarProps) {
  const [linkInput, setLinkInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [browserNotice, setBrowserNotice] = useState<{ url: string; label: string; reason: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFilePick = async (file: File) => {
    const desktopPath = window.smediaDesktop?.getDroppedFilePath
      ? window.smediaDesktop.getDroppedFilePath(file)
      : undefined;
    if (desktopPath && window.smediaDesktop?.inspectBundlePath) {
      const inspected = await window.smediaDesktop.inspectBundlePath(desktopPath);
      onBundleLoaded(inspected);
      return;
    }
    const inspected = await inspectDroppedBundle(file, desktopPath);
    onBundleLoaded(inspected);
  };

  const handleAutoLoadLink = async () => {
    const raw = linkInput.trim();
    if (!raw) return;
    setBrowserNotice(null);
    const parsed = parseStoreLink(raw);

    if (parsed.kind === 'unknown') {
      onNotify('Enter a valid APKMirror, APKPure, GitHub Release, or direct .apk/.apkm/.apks/.xapk link.', 'error');
      return;
    }

    setLoading(true);
    try {
      // Desktop native fetch (no anti-bot bypass — checks real HTTP status + PK magic bytes)
      if (window.smediaDesktop?.fetchLink) {
        const res = await window.smediaDesktop.fetchLink(parsed.url);
        if (res.status === 'loaded') {
          onBundleLoaded(res.bundle);
          setLinkInput('');
          onNotify(`Auto-loaded ${res.bundle.appName} (.${res.bundle.format}) from link!`);
          return;
        }
        // Cloudflare / HTML gate detected cleanly -> open real browser + rely on Downloads Watcher
        setBrowserNotice({
          url: parsed.url,
          label: parsed.kind === 'apkmirror' ? 'APKMirror' : parsed.kind === 'apkpure' ? 'APKPure' : 'Download page',
          reason: res.reason,
        });
        openExternalUrl(parsed.url);
        onNotify(
          watchingDownloads
            ? 'Opened in browser. Downloads watcher will auto-load the bundle once saved.'
            : 'Opened in browser. Drop the downloaded .apk/.apkm/.apks/.xapk back onto sMedia.',
          'ok'
        );
        return;
      }

      // Web browser mode: attempt direct fetch only for direct/GitHub URLs
      if (parsed.kind === 'direct' || parsed.kind === 'github') {
        const resp = await fetch(parsed.url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        const fileName = decodeURIComponent(new URL(parsed.url).pathname.split('/').pop() || 'download.apk');
        const fmt = detectBundleFormat(fileName);
        const file = new File([blob], fileName.includes('.') ? fileName : `${fileName}.${fmt}`);
        const inspected = await inspectDroppedBundle(file);
        inspected.sourceUrl = parsed.url;
        onBundleLoaded(inspected);
        setLinkInput('');
        onNotify(`Auto-loaded ${inspected.appName} (.${inspected.format})!`);
      } else {
        setBrowserNotice({
          url: parsed.url,
          label: parsed.kind === 'apkmirror' ? 'APKMirror' : 'APKPure',
          reason: 'Browser security requires completing the download directly on the store page.',
        });
        openExternalUrl(parsed.url);
      }
    } catch {
      setBrowserNotice({
        url: parsed.url,
        label: parsed.kind === 'apkmirror' ? 'APKMirror' : parsed.kind === 'apkpure' ? 'APKPure' : 'Link',
        reason: 'Could not auto-fetch directly (CORS or anti-bot gate). Open in browser and drop the saved bundle here.',
      });
      openExternalUrl(parsed.url);
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="smedia-surface rounded-2xl p-4 space-y-3">
      <div className="flex flex-col lg:flex-row lg:items-center gap-3">
        {/* Drop / Pick Button */}
        <input
          ref={inputRef}
          type="file"
          accept=".apk,.apkm,.apks,.xapk"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFilePick(f);
            e.target.value = '';
          }}
        />
        <button
          onClick={() => inputRef.current?.click()}
          className="smedia-raised rounded-xl px-4 py-2.5 flex items-center gap-2.5 text-left border border-dashed cursor-pointer shrink-0 transition-colors hover:border-[var(--accent-emerald)]"
          style={{ borderColor: 'var(--border-strong)' }}
        >
          <FolderUp className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-emerald-bright)' }} />
          <div>
            <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              Drop .apk / .apkm / .apks / .xapk
            </div>
            <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
              Drag anywhere or click to browse
            </div>
          </div>
        </button>

        {/* Link Auto-Load Input */}
        <div className="flex-1 flex items-center gap-2 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Link2
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAutoLoadLink()}
              placeholder="Paste APKMirror, APKPure, GitHub, or direct bundle link..."
              className="smedia-input w-full pl-9 pr-3 py-2.5 text-xs font-mono"
            />
          </div>
          <button
            onClick={handleAutoLoadLink}
            disabled={loading || !linkInput.trim()}
            className="smedia-btn-primary px-3.5 py-2.5 text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <DownloadCloud className="w-3.5 h-3.5" />}
            Auto-load
          </button>
        </div>

        {/* Desktop Downloads Watcher Toggle */}
        {window.smediaDesktop?.setDownloadsWatch && (
          <button
            onClick={onToggleWatch}
            className="smedia-btn-secondary px-3 py-2.5 text-[11px] flex items-center gap-1.5 cursor-pointer shrink-0"
            style={
              watchingDownloads
                ? { background: 'var(--accent-emerald-soft)', borderColor: 'var(--accent-emerald)', color: 'var(--accent-emerald-bright)' }
                : undefined
            }
            title="Automatically detect & load new .apk/.apkm/.apks/.xapk downloads from your Downloads folder"
          >
            <Radio className="w-3.5 h-3.5" />
            Watch Downloads: {watchingDownloads ? 'ON' : 'OFF'}
          </button>
        )}
      </div>

      {browserNotice && (
        <div
          className="rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs flex-wrap border"
          style={{ background: 'var(--accent-amber-soft)', borderColor: 'rgba(232,155,45,0.4)', color: 'var(--text-primary)' }}
        >
          <span className="leading-relaxed">
            <strong>{browserNotice.label}:</strong> {browserNotice.reason}{' '}
            {watchingDownloads && 'Your Desktop Downloads watcher is active and will auto-load it once saved.'}
          </span>
          <button
            onClick={() => openExternalUrl(browserNotice.url)}
            className="smedia-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer shrink-0"
          >
            <ExternalLink className="w-3 h-3" /> Reopen
          </button>
        </div>
      )}
    </section>
  );
}
