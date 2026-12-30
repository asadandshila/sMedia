/**
 * Canonical APKMirror & APKPure reference URL builders.
 * Always scopes searches to the exact Android package ID.
 */
export function buildApkMirrorUrl(packageName: string): string {
  const pkg = String(packageName || '').trim();
  return `https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s=${encodeURIComponent(pkg)}`;
}

export function buildApkPureUrl(packageName: string): string {
  const pkg = String(packageName || '').trim();
  return `https://apkpure.com/search?q=${encodeURIComponent(pkg)}`;
}
