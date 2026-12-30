import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const USER_AGENT = 'sMedia-Pipeline/2.0 (+https://github.com/MorpheApp)';

function parseSizeText(text) {
  const m = String(text || '').trim().match(/^([\d.,]+)\s*(Bytes|B|KB|MB|GB)$/i);
  if (!m) return null;
  const val = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(val)) return null;
  const unit = m[2].toUpperCase();
  if (unit === 'B' || unit === 'BYTES') return Math.round(val);
  if (unit === 'KB') return Math.round(val * 1024);
  if (unit === 'MB') return Math.round(val * 1024 * 1024);
  if (unit === 'GB') return Math.round(val * 1024 * 1024 * 1024);
  return null;
}

export function cleanRepoSlug(repo) {
  return String(repo || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
}

/**
 * Zero-rate-limit GitHub latest release resolver.
 * Uses GITHUB_TOKEN REST API when available, and automatically falls back to
 * /releases/latest redirect + /releases/expanded_assets/<tag> HTML parsing.
 */
export async function resolveReleaseByTag(repo, tag) {
  const slug = cleanRepoSlug(repo);
  if (!/^[^/]+\/[^/]+$/.test(slug) || !tag) return null;

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (token) {
    try {
      const apiRes = await fetch(`https://api.github.com/repos/${slug}/releases/tags/${encodeURIComponent(tag)}`, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (apiRes.ok) {
        const json = await apiRes.json();
        return {
          repo: slug,
          tag: json.tag_name,
          publishedAt: json.published_at || new Date().toISOString(),
          releaseUrl: json.html_url,
          assets: (json.assets || []).map((a) => ({
            name: a.name,
            url: a.browser_download_url,
            size: typeof a.size === 'number' ? a.size : null,
            updatedAt: a.updated_at || json.published_at || null,
          })),
        };
      }
      if (apiRes.status === 404) return null;
    } catch {
      // Fallback to HTML resolver below
    }
  }

  try {
    const assetsRes = await fetch(
      `https://github.com/${slug}/releases/expanded_assets/${encodeURIComponent(tag)}`,
      {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!assetsRes.ok) return null;
    const html = await assetsRes.text();
    const assets = [];
    for (const block of html.split('<li')) {
      const hrefMatch = block.match(/href="(\/[^"]+\/releases\/download\/[^"]+)"/);
      if (!hrefMatch) continue;
      const href = hrefMatch[1];
      const name = decodeURIComponent(href.split('/').pop() || '');
      if (!name || name.endsWith('.asc') || name.endsWith('.sha256')) continue;
      const sizeMatch = block.match(/([\d.,]+\s*(?:Bytes|B|KB|MB|GB))/i);
      const timeMatch = block.match(/datetime="([^"]+)"/i);
      assets.push({
        name,
        url: `https://github.com${href}`,
        size: sizeMatch ? parseSizeText(sizeMatch[1]) : null,
        updatedAt: timeMatch ? timeMatch[1] : null,
      });
    }
    return {
      repo: slug,
      tag,
      publishedAt: new Date().toISOString(),
      releaseUrl: `https://github.com/${slug}/releases/tag/${encodeURIComponent(tag)}`,
      assets,
    };
  } catch {
    return null;
  }
}

export async function resolveLatestRelease(repo) {
  const slug = cleanRepoSlug(repo);
  if (!/^[^/]+\/[^/]+$/.test(slug)) return null;

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (token) {
    try {
      const apiRes = await fetch(`https://api.github.com/repos/${slug}/releases/latest`, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (apiRes.ok) {
        const json = await apiRes.json();
        return {
          repo: slug,
          tag: json.tag_name,
          publishedAt: json.published_at || new Date().toISOString(),
          releaseUrl: json.html_url,
          assets: (json.assets || []).map((a) => ({
            name: a.name,
            url: a.browser_download_url,
            size: typeof a.size === 'number' ? a.size : null,
          })),
        };
      }
    } catch {
      // Fallback to HTML resolver below
    }
  }

  try {
    const latestRes = await fetch(`https://github.com/${slug}/releases/latest`, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
    if (!latestRes.ok) return null;
    const finalUrl = latestRes.url;
    const tagMatch = finalUrl.match(/\/releases\/tag\/([^/?#]+)/);
    if (!tagMatch) return null;
    const tag = decodeURIComponent(tagMatch[1]);

    const assetsRes = await fetch(
      `https://github.com/${slug}/releases/expanded_assets/${encodeURIComponent(tag)}`,
      {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(15000),
      }
    );

    const assets = [];
    if (assetsRes.ok) {
      const html = await assetsRes.text();
      for (const block of html.split('<li')) {
        const hrefMatch = block.match(/href="(\/[^"]+\/releases\/download\/[^"]+)"/);
        if (!hrefMatch) continue;
        const href = hrefMatch[1];
        const name = decodeURIComponent(href.split('/').pop() || '');
        if (!name || name.endsWith('.asc') || name.endsWith('.sha256')) continue;
        const sizeMatch = block.match(/([\d.,]+\s*(?:Bytes|B|KB|MB|GB))/i);
        assets.push({
          name,
          url: `https://github.com${href}`,
          size: sizeMatch ? parseSizeText(sizeMatch[1]) : null,
        });
      }
    }

    return {
      repo: slug,
      tag,
      publishedAt: new Date().toISOString(),
      releaseUrl: finalUrl,
      assets,
    };
  } catch {
    return null;
  }
}

export async function downloadFile(url, destPath, retries = 2) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const headers = { 'User-Agent': USER_AGENT };
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
      if (token && url.includes('api.github.com')) {
        headers.Authorization = `Bearer ${token}`;
        headers.Accept = 'application/octet-stream';
      }
      const res = await fetch(url, {
        redirect: 'follow',
        headers,
        signal: AbortSignal.timeout(120000),
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
      }
      const partPath = `${destPath}.part`;
      const nodeStream = Readable.fromWeb(res.body);
      await pipeline(nodeStream, fs.createWriteStream(partPath));
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      fs.renameSync(partPath, destPath);
      const stat = fs.statSync(destPath);
      return { filePath: destPath, size: stat.size };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

export async function computeSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function appendGithubOutput(key, value) {
  const outPath = process.env.GITHUB_OUTPUT;
  if (!outPath) return;
  const serialized = String(value).replace(/\r?\n/g, ' ');
  fs.appendFileSync(outPath, `${key}=${serialized}\n`, 'utf8');
}

export function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Bounded concurrent async mapper preserving input order.
 */
export async function mapWithConcurrency(items, limit, workerFn) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  if (list.length === 0) return results;
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(limit || 4, list.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIdx < list.length) {
      const idx = nextIdx++;
      results[idx] = await workerFn(list[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}
