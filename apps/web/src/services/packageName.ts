/**
 * Converts an app name or ID into a valid side-by-side Android package name
 * matching: smedia.<appname>.com
 */
export function toSMediaPackageName(nameOrId: string): string {
  let raw = String(nameOrId || '').trim().toLowerCase();
  if (raw.includes('twitter')) raw = 'twitter';
  const slug = raw
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
  let safe = slug || 'app';
  if (!/^[a-z]/.test(safe)) {
    safe = `app${safe}`;
  }
  return `smedia.${safe}.com`;
}
