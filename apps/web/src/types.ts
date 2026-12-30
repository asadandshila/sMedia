export type PatcherKind = 'universal' | 'morphe' | 'revanced' | 'community';

export interface MergeStage {
  engine: 'morphe' | 'revanced';
  bundles: string[];
  continueOnError?: boolean;
  stripLibs?: string;
  force?: boolean;
  exclusive?: boolean;
  prerelease?: boolean;
  includePatches?: string[];
  excludePatches?: string[];
  options?: Record<string, string>;
}

export interface ManifestVariant {
  id: string;
  label: string;
  patcher: PatcherKind;
  features: string[];
  stages: MergeStage[];
  status: 'ready' | 'awaiting-stock-apk' | 'failed';
  version: string;
  patcherVersion: string | null;
  patchedPackageName?: string | null;
  sideBySide?: boolean;
  appLabel?: string | null;
  abis?: string[];
  minSdk?: number | null;
  targetSdk?: number | null;
  signatureVerified?: boolean;
  v2Signed?: boolean;
  v3Signed?: boolean;
  signerSha256?: string | null;
  sourceFormat?: string | null;
  mergedWithApkEditor?: boolean;
  bundles: string[];
  fileName: string | null;
  fileSize: number;
  sha256: string | null;
  downloadUrl: string | null;
  builtAt: string | null;
  note: string | null;
}

export interface ManifestApp {
  id: string;
  packageName: string;
  patchedPackageName?: string | null;
  sideBySide?: boolean;
  name: string;
  category: string;
  description: string;
  iconUrl: string | null;
  recommendedVersion: string | null;
  apkMirrorUrl: string;
  apkPureUrl: string;
  stockAssetName: string | null;
  variants: ManifestVariant[];
}

export interface ManifestPatcher {
  id: PatcherKind;
  name: string;
  description: string;
  repo: string;
  cliRepo?: string;
  accent: string;
  latestVersion: string | null;
  cliVersion: string | null;
}

export interface ManifestUpdate {
  id: string;
  type: 'apk-build' | 'companion-release' | 'patcher-release';
  appId: string | null;
  appName: string;
  variantLabel: string;
  patcher: PatcherKind;
  version: string;
  summary: string;
  date: string;
  downloadUrl: string | null;
}

export interface ClientReleaseInfo {
  version: string;
  releaseTag: string;
  releaseUrl: string;
  windowsInstallerUrl: string;
  windowsPortableUrl: string;
  androidApkUrl: string;
  updatedAt?: string;
}

export interface ClientUpdateStatus {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  installerUrl: string;
  portableUrl: string;
  androidApkUrl: string;
  releaseUrl: string;
  checkedAt: string;
  source?: string;
  error?: string | null;
}

export interface CustomBuildEntry {
  id: string;
  name: string;
  version: string;
  fileName: string;
  fileSize: number;
  downloadUrl: string;
  builtAt: string;
}

export interface SMediaManifest {
  schemaVersion: number;
  generatedAt: string;
  repository: string;
  releaseTag: string;
  stockReleaseTag: string;
  acceptedFormats?: string[];
  sideBySide?: { enabled: boolean; pattern: string };
  signing?: { scheme: string; persistentKey: boolean; signerSha256: string | null };
  customBuilds?: CustomBuildEntry[];
  clients?: ClientReleaseInfo;
  categories: string[];
  patchers: ManifestPatcher[];
  apps: ManifestApp[];
  updates: ManifestUpdate[];
}

export interface FullCatalogBundleRef {
  r: string;
  n: string;
  s: number;
  pc: number;
  o?: number;
}

export interface FullCatalogApp {
  p: string;
  sp: string;
  n: string;
  c: string;
  i?: string;
  ins: number;
  f?: number;
  v?: string;
  vs?: string[];
  bc: number;
  pc: number;
  u: number;
  b: FullCatalogBundleRef[];
}

export interface FullCatalogBundle {
  r: string;
  n: string;
  d: string;
  pc: number;
  s: number;
  u: number;
  o?: number;
  av?: string;
  t: string[];
}

export interface AppsCatalog {
  schemaVersion: number;
  generatedAt: string;
  source: string;
  totalApps: number;
  totalBundles: number;
  categories: Array<{ name: string; count: number }>;
  apps: FullCatalogApp[];
  bundles: FullCatalogBundle[];
}

export interface CommunityBundle {
  repo: string;
  name: string;
  author: string;
  description: string;
  patchCount: number;
  stars: number;
  updatedAt: number;
  avatarUrl?: string;
  bundleIconUrl?: string;
  targetApps: string[];
  isOfficial?: boolean;
}

export interface WorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
  head_branch: string;
}

export interface AdbDevice {
  serial: string;
  state: string;
  model: string;
  abi: string | null;
}

export interface PipelineConfig {
  repo: string;
  manifestUrl: string;
  githubToken: string;
}

export interface MergerPrefill {
  appId?: string;
  appName?: string;
  packageName?: string;
  category?: string;
  iconUrl?: string | null;
  recommendedVersion?: string | null;
  patchedPackageName?: string | null;
  sideBySide?: boolean;
  features?: string[];
  bundles?: string[];
  includePatches?: string[];
  excludePatches?: string[];
  options?: Record<string, string>;
}

export interface CustomBuildPayload {
  id: string;
  packageName: string;
  patchedPackageName: string;
  sideBySide: boolean;
  name: string;
  customAppName?: string;
  customIconUrl?: string;
  category: string;
  recommendedVersion: string;
  stripLibs?: string;
  force: boolean;
  exclusive: boolean;
  bundles: string[];
  includePatches: string[];
  excludePatches: string[];
  options: Record<string, string>;
}

export interface CustomBuildResult {
  ok: boolean;
  outputPath?: string;
  packageName?: string;
  versionName?: string;
  appLabel?: string;
  fileSize?: number;
  abis?: string[];
  signatureVerified?: boolean;
  error?: string;
}

export interface HardwareInfo {
  cpuModel: string;
  cpuCores: number;
  totalMemBytes: number;
  freeMemBytes: number;
  gpuStatus: Record<string, string>;
  recommendedParallelDownloads: number;
}

export interface CacheBucketStat {
  bytes: number;
  files: number;
}

export interface CacheStats {
  stock: CacheBucketStat;
  bundles: CacheBucketStat;
  enginesTools: CacheBucketStat;
  work: CacheBucketStat;
  customBuilds: CacheBucketStat;
  cacheRoot: string;
}

export interface LocalCustomBuild {
  fileName: string;
  filePath: string;
  fileSize: number;
  modifiedAt: string;
  appName: string;
  appLabel: string;
  packageName: string;
  originalPackageName: string;
  sideBySide: boolean;
  version: string;
  abis: string[];
  signatureVerified: boolean;
  v2Signed: boolean;
  v3Signed: boolean;
  signerSha256: string | null;
}

declare global {
  interface Window {
    smediaDesktop?: {
      isDesktop: true;
      getAppInfo: () => Promise<{
        version: string;
        platform: string;
        downloadsDir: string;
        isInstalled?: boolean;
        execPath?: string;
      }>;
      checkForUpdate: (repo?: string) => Promise<ClientUpdateStatus>;
      downloadAndInstallUpdate: (installerUrl: string) => Promise<{ ok: boolean; installerPath: string }>;
      onUpdateProgress: (
        cb: (ev: { percent: number; downloaded: number; total: number | null }) => void
      ) => () => void;
      onOpenUpdateCheck: (cb: () => void) => () => void;
      getDroppedFilePath: (file: File) => string;
      downloadApk: (payload: {
        id: string;
        url: string;
        fileName: string;
        expectedSha256?: string | null;
      }) => Promise<{ ok: boolean; filePath: string; sha256: string; shaVerified: boolean | null }>;
      onDownloadProgress: (
        cb: (ev: { id: string; percent: number; downloaded: number; total: number | null }) => void
      ) => () => void;
      inspectBundlePath: (filePath: string) => Promise<{
        fileName: string;
        format: 'apk' | 'apkm' | 'apks' | 'xapk';
        fileSize: number;
        packageName: string;
        appName: string;
        versionName: string;
        versionCode?: string;
        splitCount: number;
        abis: string[];
        filePath: string;
      }>;
      readBundleBytes: (filePath: string) => Promise<Uint8Array>;
      mergeBundle: (filePath: string) => Promise<{ ok: boolean; mergedPath: string; version: string }>;
      cloneBundlePackage: (payload: {
        filePath: string;
        targetPackageName: string;
      }) => Promise<{ ok: boolean; clonedPath: string; packageName: string }>;
      fetchLink: (url: string) => Promise<
        | {
            status: 'loaded';
            bundle: {
              fileName: string;
              format: 'apk' | 'apkm' | 'apks' | 'xapk';
              fileSize: number;
              packageName: string;
              appName: string;
              versionName: string;
              splitCount: number;
              abis: string[];
              filePath: string;
            };
          }
        | { status: 'browser-required'; statusCode: number; reason: string; url: string }
      >;
      setDownloadsWatch: (enabled: boolean) => Promise<{ watching: boolean; dir: string }>;
      onDownloadDetected: (
        cb: (bundle: {
          fileName: string;
          format: 'apk' | 'apkm' | 'apks' | 'xapk';
          fileSize: number;
          packageName: string;
          appName: string;
          versionName: string;
          splitCount: number;
          abis: string[];
          filePath: string;
        }) => void
      ) => () => void;
      adbDevices: () => Promise<{ available: boolean; devices: AdbDevice[] }>;
      adbInstall: (payload: { serial: string; filePath: string }) => Promise<{ ok: boolean; output: string }>;
      adbInstallBundle: (payload: { serial: string; filePath: string }) => Promise<{ ok: boolean; output: string }>;
      openDownloadsDir: () => Promise<void>;
      pickImageFile: () => Promise<{ filePath: string; dataUrl: string } | null>;
      buildCustomApk: (payload: CustomBuildPayload) => Promise<CustomBuildResult>;
      onBuildLog: (cb: (line: string) => void) => () => void;
      getHardwareInfo: () => Promise<HardwareInfo>;
      getCacheStats: () => Promise<CacheStats>;
      clearCache: (scope: 'work' | 'stock' | 'all-cache') => Promise<CacheStats>;
      listLocalBuilds: () => Promise<LocalCustomBuild[]>;
      deleteLocalBuild: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
      saveJson: (fileName: string, content: string) => Promise<boolean>;
      revealFile: (filePath: string) => Promise<void>;
      openExternal: (url: string) => Promise<void>;
    };
  }
}
