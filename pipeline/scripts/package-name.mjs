/**
 * Converts an app name or ID into a valid side-by-side Android package name
 * matching the pattern: smedia.<appname>.com
 *
 * Examples:
 *   "YouTube"        -> "smedia.youtube.com"
 *   "YouTube Music"  -> "smedia.youtubemusic.com"
 *   "X (Twitter)"    -> "smedia.twitter.com"
 *   "Google Photos"  -> "smedia.googlephotos.com"
 */
export function toSMediaPackageName(nameOrId) {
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

export function isValidAndroidPackage(pkg) {
  return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(String(pkg || '').trim());
}
