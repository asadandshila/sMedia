export type BundleFormat = 'apk' | 'apkm' | 'apks' | 'xapk';

export interface InspectedBundle {
  fileName: string;
  format: BundleFormat;
  fileSize: number;
  packageName: string;
  appName: string;
  versionName: string;
  versionCode?: string;
  splitCount: number;
  abis: string[];
  filePath?: string; // Desktop only
  file?: File; // Browser drop/pick reference
  sourceUrl?: string;
}

export interface ParsedStoreLink {
  kind: 'apkmirror' | 'apkpure' | 'github' | 'direct' | 'unknown';
  url: string;
  packageHint: string | null;
  appHint: string | null;
  versionHint: string | null;
}

export function isSupportedBundleName(name: string): boolean {
  return /\.(apk|apkm|apks|xapk)$/i.test(name.trim());
}

export function detectBundleFormat(name: string): BundleFormat {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith('.apkm')) return 'apkm';
  if (lower.endsWith('.apks')) return 'apks';
  if (lower.endsWith('.xapk')) return 'xapk';
  return 'apk';
}

export function parseStoreLink(rawUrl: string): ParsedStoreLink {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { kind: 'unknown', url: trimmed, packageHint: null, appHint: null, versionHint: null };
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  if (/\.(apk|apkm|apks|xapk)(\?|$)/i.test(path)) {
    const file = decodeURIComponent(path.split('/').pop() || '');
    const verMatch = file.match(/(\d+\.\d+(?:\.\d+)*)/);
    return {
      kind: 'direct',
      url: parsed.toString(),
      packageHint: /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+/i.test(file) ? file.replace(/\.(apk|apkm|apks|xapk)$/i, '') : null,
      appHint: file.replace(/\.(apk|apkm|apks|xapk)$/i, ''),
      versionHint: verMatch ? verMatch[1] : null,
    };
  }

  if (host.includes('github.com') && path.includes('/releases/download/')) {
    const file = decodeURIComponent(path.split('/').pop() || '');
    return {
      kind: 'github',
      url: parsed.toString(),
      packageHint: null,
      appHint: file,
      versionHint: null,
    };
  }

  if (host.includes('apkmirror.com')) {
    const segs = path.split('/').filter(Boolean);
    const verMatch = path.match(/(\d+-\d+(?:-\d+)*)/);
    return {
      kind: 'apkmirror',
      url: parsed.toString(),
      packageHint: null,
      appHint: segs[2]?.replace(/-/g, ' ') || segs[1]?.replace(/-/g, ' ') || null,
      versionHint: verMatch ? verMatch[1].replace(/-/g, '.') : null,
    };
  }

  if (host.includes('apkpure.com') || host.includes('apkpure.net')) {
    const segs = path.split('/').filter(Boolean);
    const pkgSeg = segs.find((s) => /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i.test(s)) || null;
    const appSeg = segs.find((s) => !/^(download|apk|versions|search)$/i.test(s) && s !== pkgSeg) || null;
    return {
      kind: 'apkpure',
      url: parsed.toString(),
      packageHint: pkgSeg,
      appHint: appSeg ? appSeg.replace(/-/g, ' ') : null,
      versionHint: null,
    };
  }

  return { kind: 'unknown', url: parsed.toString(), packageHint: null, appHint: null, versionHint: null };
}

/**
 * Pure browser ZIP Central Directory inspector.
 * Reads only the tail of the file (End of Central Directory + directory entries)
 * and inflates info.json (.apkm) or manifest.json (.xapk) via DecompressionStream.
 */
export async function inspectDroppedBundle(file: File, desktopPath?: string): Promise<InspectedBundle> {
  const format = detectBundleFormat(file.name);
  const fallbackName = file.name.replace(/\.(apk|apkm|apks|xapk)$/i, '');
  const verMatch = fallbackName.match(/(\d+\.\d+(?:\.\d+)*)/);
  const pkgMatch = fallbackName.match(/([a-z][a-z0-9_]*(?:\.[a-z0-9_]+){2,})/i);

  const result: InspectedBundle = {
    fileName: file.name,
    format,
    fileSize: file.size,
    packageName: pkgMatch ? pkgMatch[1] : 'unknown.package',
    appName: fallbackName,
    versionName: verMatch ? verMatch[1] : 'unknown',
    splitCount: format === 'apk' ? 1 : 0,
    abis: [],
    filePath: desktopPath,
    file,
  };

  try {
    const tailLen = Math.min(file.size, 65536 + 22);
    const tailBuf = new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer());
    const dv = new DataView(tailBuf.buffer, tailBuf.byteOffset, tailBuf.byteLength);

    let eocdOffset = -1;
    for (let i = tailBuf.length - 22; i >= 0; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) return result;

    const cdSize = dv.getUint32(eocdOffset + 12, true);
    const cdOffset = dv.getUint32(eocdOffset + 16, true);
    if (cdOffset + cdSize > file.size || cdSize > 4 * 1024 * 1024) return result;

    const cdBuf = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
    const cdView = new DataView(cdBuf.buffer, cdBuf.byteOffset, cdBuf.byteLength);
    const decoder = new TextDecoder();

    let pos = 0;
    let apkSplits = 0;
    let metaEntry: { method: number; compSize: number; localOffset: number } | null = null;

    while (pos + 46 <= cdBuf.length && cdView.getUint32(pos, true) === 0x02014b50) {
      const method = cdView.getUint16(pos + 10, true);
      const compSize = cdView.getUint32(pos + 20, true);
      const nameLen = cdView.getUint16(pos + 28, true);
      const extraLen = cdView.getUint16(pos + 30, true);
      const commentLen = cdView.getUint16(pos + 32, true);
      const localOffset = cdView.getUint32(pos + 42, true);
      const name = decoder.decode(cdBuf.subarray(pos + 46, pos + 46 + nameLen));

      if (name.toLowerCase().endsWith('.apk')) apkSplits += 1;
      if (name === 'info.json' || name === 'manifest.json') {
        metaEntry = { method, compSize, localOffset };
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }

    if (format !== 'apk' && apkSplits > 0) {
      result.splitCount = apkSplits;
    }

    if (metaEntry && metaEntry.compSize > 0 && metaEntry.compSize < 512 * 1024) {
      const lfhBuf = new Uint8Array(await file.slice(metaEntry.localOffset, metaEntry.localOffset + 30).arrayBuffer());
      const lfhView = new DataView(lfhBuf.buffer, lfhBuf.byteOffset, lfhBuf.byteLength);
      if (lfhView.getUint32(0, true) === 0x04034b50) {
        const lNameLen = lfhView.getUint16(26, true);
        const lExtraLen = lfhView.getUint16(28, true);
        const dataStart = metaEntry.localOffset + 30 + lNameLen + lExtraLen;
        const rawBytes = new Uint8Array(await file.slice(dataStart, dataStart + metaEntry.compSize).arrayBuffer());

        let jsonText = '';
        if (metaEntry.method === 0) {
          jsonText = decoder.decode(rawBytes);
        } else if (metaEntry.method === 8 && typeof DecompressionStream !== 'undefined') {
          const ds = new DecompressionStream('deflate-raw');
          const writer = ds.writable.getWriter();
          writer.write(rawBytes);
          writer.close();
          const decomp = await new Response(ds.readable).text();
          jsonText = decomp;
        }

        if (jsonText) {
          const meta = JSON.parse(jsonText) as Record<string, unknown>;
          if (typeof meta.pname === 'string') result.packageName = meta.pname;
          if (typeof meta.package_name === 'string') result.packageName = meta.package_name;
          if (typeof meta.app_name === 'string') result.appName = meta.app_name;
          if (typeof meta.name === 'string') result.appName = meta.name;
          if (typeof meta.release_version === 'string') result.versionName = meta.release_version;
          if (typeof meta.version_name === 'string') result.versionName = meta.version_name;
          if (meta.versioncode !== undefined) result.versionCode = String(meta.versioncode);
          if (meta.version_code !== undefined) result.versionCode = String(meta.version_code);
          if (Array.isArray(meta.arches)) result.abis = meta.arches.map(String);
        }
      }
    }
  } catch {
    // Graceful filename fallback
  }

  return result;
}
