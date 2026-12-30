import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('smediaDesktop', {
  isDesktop: true,
  getAppInfo: () =>
    ipcRenderer.invoke('app:info') as Promise<{
      version: string;
      platform: string;
      downloadsDir: string;
      isInstalled?: boolean;
      execPath?: string;
    }>,
  checkForUpdate: (repo?: string) =>
    ipcRenderer.invoke('update:check', repo),
  downloadAndInstallUpdate: (installerUrl: string) =>
    ipcRenderer.invoke('update:downloadAndInstall', installerUrl) as Promise<{
      ok: boolean;
      installerPath: string;
    }>,
  onUpdateProgress: (
    cb: (ev: { percent: number; downloaded: number; total: number | null }) => void
  ) => {
    const listener = (_e: unknown, data: { percent: number; downloaded: number; total: number | null }) =>
      cb(data);
    ipcRenderer.on('update:download-progress', listener);
    return () => ipcRenderer.removeListener('update:download-progress', listener);
  },
  onOpenUpdateCheck: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('update:open-check', listener);
    return () => ipcRenderer.removeListener('update:open-check', listener);
  },
  getDroppedFilePath: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  downloadApk: (payload: {
    id: string;
    url: string;
    fileName: string;
    expectedSha256?: string | null;
  }) =>
    ipcRenderer.invoke('apk:download', payload) as Promise<{
      ok: boolean;
      filePath: string;
      sha256: string;
      shaVerified: boolean | null;
    }>,
  onDownloadProgress: (
    cb: (ev: { id: string; percent: number; downloaded: number; total: number | null }) => void
  ) => {
    const listener = (_e: unknown, data: { id: string; percent: number; downloaded: number; total: number | null }) =>
      cb(data);
    ipcRenderer.on('apk:download-progress', listener);
    return () => ipcRenderer.removeListener('apk:download-progress', listener);
  },
  inspectBundlePath: (filePath: string) =>
    ipcRenderer.invoke('bundle:inspectPath', filePath),
  readBundleBytes: (filePath: string) =>
    ipcRenderer.invoke('bundle:readBytes', filePath) as Promise<Uint8Array>,
  mergeBundle: (filePath: string) =>
    ipcRenderer.invoke('bundle:merge', filePath) as Promise<{ ok: boolean; mergedPath: string; version: string }>,
  cloneBundlePackage: (payload: { filePath: string; targetPackageName: string }) =>
    ipcRenderer.invoke('bundle:clonePackage', payload) as Promise<{
      ok: boolean;
      clonedPath: string;
      packageName: string;
    }>,
  fetchLink: (url: string) =>
    ipcRenderer.invoke('link:fetch', url),
  setDownloadsWatch: (enabled: boolean) =>
    ipcRenderer.invoke('downloads:setWatch', enabled) as Promise<{ watching: boolean; dir: string }>,
  onDownloadDetected: (cb: (bundle: unknown) => void) => {
    const listener = (_e: unknown, data: unknown) => cb(data);
    ipcRenderer.on('downloads:detected', listener);
    return () => ipcRenderer.removeListener('downloads:detected', listener);
  },
  adbDevices: () =>
    ipcRenderer.invoke('adb:devices') as Promise<{
      available: boolean;
      devices: Array<{ serial: string; state: string; model: string; abi: string | null }>;
    }>,
  adbInstall: (payload: { serial: string; filePath: string }) =>
    ipcRenderer.invoke('adb:install', payload) as Promise<{ ok: boolean; output: string }>,
  adbInstallBundle: (payload: { serial: string; filePath: string }) =>
    ipcRenderer.invoke('adb:installBundle', payload) as Promise<{ ok: boolean; output: string }>,
  openDownloadsDir: () => ipcRenderer.invoke('shell:openDownloads') as Promise<void>,
  pickImageFile: () =>
    ipcRenderer.invoke('dialog:pickImage') as Promise<{ filePath: string; dataUrl: string } | null>,
  buildCustomApk: (payload: unknown) =>
    ipcRenderer.invoke('build:customApk', payload),
  onBuildLog: (cb: (line: string) => void) => {
    const listener = (_e: unknown, line: string) => cb(line);
    ipcRenderer.on('build:log', listener);
    return () => ipcRenderer.removeListener('build:log', listener);
  },
  getHardwareInfo: () => ipcRenderer.invoke('system:hardwareInfo'),
  getCacheStats: () => ipcRenderer.invoke('cache:stats'),
  clearCache: (scope: 'work' | 'stock' | 'all-cache') => ipcRenderer.invoke('cache:clear', scope),
  listLocalBuilds: () => ipcRenderer.invoke('builds:listLocal'),
  deleteLocalBuild: (filePath: string) =>
    ipcRenderer.invoke('builds:deleteLocal', filePath) as Promise<{ ok: boolean; error?: string }>,
  saveJson: (fileName: string, content: string) =>
    ipcRenderer.invoke('dialog:saveJson', { fileName, content }) as Promise<boolean>,
  revealFile: (filePath: string) =>
    ipcRenderer.invoke('shell:revealFile', filePath) as Promise<void>,
  openExternal: (url: string) =>
    ipcRenderer.invoke('shell:openExternal', url) as Promise<void>,
});
