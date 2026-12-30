/**
 * Canonical APKMirror & APKPure search/reference URL builders.
 * Always targets exact Android package names to prevent wrong-app matches.
 */
export function buildApkMirrorUrl(packageName) {
  const pkg = String(packageName || '').trim();
  return `https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s=${encodeURIComponent(pkg)}`;
}

export function buildApkPureUrl(packageName) {
  const pkg = String(packageName || '').trim();
  return `https://apkpure.com/search?q=${encodeURIComponent(pkg)}`;
}
