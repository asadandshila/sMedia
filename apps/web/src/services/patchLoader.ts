export interface BundlePatchOption {
  key: string;
  title: string;
  description: string;
  required: boolean;
  type: string;
  defaultValue: unknown;
  values: Record<string, string | null> | null;
}

export interface BundlePatchItem {
  name: string;
  description: string;
  category: string;
  bundle: string;
  isDefault: boolean;
  options: BundlePatchOption[];
  versions: string[];
}

export interface LoadedBundlePatches {
  patches: BundlePatchItem[];
  versions: string[];
  bundleVersions: Record<string, string>;
  errors: string[];
}

const DEAD_REPOS = new Set(['revanced/revanced-patches']);

export function filterActiveBundles(bundles: string[]): string[] {
  return Array.from(
    new Set(
      bundles
        .map((b) => String(b || '').trim().split('@')[0].replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, ''))
        .filter((b) => b && /^[^/]+\/[^/]+$/.test(b) && !DEAD_REPOS.has(b.toLowerCase()))
    )
  );
}

const cache = new Map<string, { at: number; data: LoadedBundlePatches }>();

export async function fetchLivePatchesForApp(
  bundles: string[],
  packageName: string
): Promise<LoadedBundlePatches> {
  const cleanBundles = filterActiveBundles(bundles);
  const key = `${cleanBundles.join(',')}|${packageName}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;

  const patches: BundlePatchItem[] = [];
  const versionsSet = new Set<string>();
  const bundleVersions: Record<string, string> = {};
  const errors: string[] = [];

  await Promise.all(
    cleanBundles.map(async (repo) => {
      let parsed: Record<string, unknown> | unknown[] | null = null;
      for (const branch of ['main', 'master']) {
        try {
          const res = await fetch(`https://raw.githubusercontent.com/${repo}/${branch}/patches-list.json`, {
            signal: AbortSignal.timeout(10000),
          });
          if (!res.ok) continue;
          parsed = (await res.json()) as Record<string, unknown> | unknown[];
          break;
        } catch {
          // try next branch
        }
      }
      if (!parsed) {
        errors.push(`Could not load patches-list.json from ${repo}`);
        return;
      }

      if (!Array.isArray(parsed) && typeof parsed.version === 'string') {
        bundleVersions[repo] = parsed.version;
      }

      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { patches?: unknown[] }).patches)
          ? ((parsed as { patches: unknown[] }).patches as Array<Record<string, unknown>>)
          : [];

      for (const raw of list) {
        const p = raw as Record<string, unknown>;
        const name = String(p.name || '').trim();
        if (!name) continue;

        const cp = p.compatiblePackages;
        let matches = false;
        const pVersions: string[] = [];

        if (!cp) {
          matches = true;
        } else if (Array.isArray(cp)) {
          if (cp.length === 0) {
            matches = true;
          } else {
            for (const entry of cp as Array<Record<string, unknown>>) {
              const pkg = String(entry?.packageName || entry?.name || '');
              if (!pkg || pkg === packageName) {
                matches = true;
                if (Array.isArray(entry?.targets)) {
                  for (const t of entry.targets as Array<Record<string, unknown>>) {
                    if (t?.version && t.version !== 'null') {
                      const v = String(t.version);
                      pVersions.push(v);
                      versionsSet.add(v);
                    }
                  }
                }
                if (Array.isArray(entry?.versions)) {
                  for (const v of entry.versions) {
                    if (v && v !== 'null') {
                      const vs = String(v);
                      pVersions.push(vs);
                      versionsSet.add(vs);
                    }
                  }
                }
              }
            }
          }
        } else if (typeof cp === 'object') {
          const obj = cp as Record<string, unknown>;
          const keys = Object.keys(obj);
          if (keys.length === 0) {
            matches = true;
          } else if (Object.prototype.hasOwnProperty.call(obj, packageName)) {
            matches = true;
            const vers = obj[packageName];
            if (Array.isArray(vers)) {
              for (const v of vers) {
                if (v && v !== 'null') {
                  const vs = String(v);
                  pVersions.push(vs);
                  versionsSet.add(vs);
                }
              }
            }
          }
        }

        if (!matches) continue;

        const options: BundlePatchOption[] = Array.isArray(p.options)
          ? (p.options as Array<Record<string, unknown>>).map((o) => {
              let vals: Record<string, string | null> | null = null;
              if (o.values && typeof o.values === 'object' && !Array.isArray(o.values)) {
                vals = o.values as Record<string, string | null>;
              }
              return {
                key: String(o.key || ''),
                title: String(o.title || o.key || ''),
                description: String(o.description || '').trim(),
                required: Boolean(o.required),
                type: String(o.type || 'string'),
                defaultValue: o.default ?? '',
                values: vals,
              };
            }).filter((o) => Boolean(o.key))
          : [];

        patches.push({
          name,
          description: String(p.description || ''),
          category: String(p.category || 'General'),
          bundle: repo,
          isDefault: p.default === true || p.use === true,
          options,
          versions: Array.from(new Set(pVersions)),
        });
      }
    })
  );

  patches.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  const versions = Array.from(versionsSet).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

  const data: LoadedBundlePatches = { patches, versions, bundleVersions, errors };
  cache.set(key, { at: Date.now(), data });
  return data;
}
