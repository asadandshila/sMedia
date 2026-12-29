package com.smedia.manager.data

data class ManifestVariant(
    val id: String,
    val label: String,
    val patcher: String, // universal | morphe | revanced | community
    val features: List<String>,
    val status: String, // ready | awaiting-stock-apk | failed
    val version: String,
    val fileName: String?,
    val fileSize: Long,
    val sha256: String?,
    val downloadUrl: String?,
    val builtAt: String?,
    val patchedPackageName: String? = null,
    val sideBySide: Boolean = true,
    val abis: List<String> = emptyList(),
    val signatureVerified: Boolean = false,
)

data class StoreApp(
    val id: String,
    val packageName: String,
    val patchedPackageName: String? = null,
    val sideBySide: Boolean = false,
    val name: String,
    val category: String,
    val description: String,
    val iconUrl: String?,
    val recommendedVersion: String?,
    val apkMirrorUrl: String,
    val apkPureUrl: String,
    val variants: List<ManifestVariant>,
    val installedVersion: String? = null,
    val patchedInstalledVersion: String? = null,
    val bundleCount: Int = 0,
    val patchCount: Int = 0,
    val isFeatured: Boolean = false,
    val isCatalogOnly: Boolean = false,
    val topBundles: List<String> = emptyList(),
    val topBundleRepos: List<String> = emptyList(),
    val installs: Long = 0L,
) {
    val isInstalled: Boolean get() = !installedVersion.isNullOrBlank()
    val isPatchedInstalled: Boolean get() = !patchedInstalledVersion.isNullOrBlank()
    val hasReadyApk: Boolean get() = variants.any { it.status == "ready" && !it.downloadUrl.isNullOrBlank() }
}

data class PatcherInfo(
    val id: String,
    val name: String,
    val description: String,
    val repo: String,
    val latestVersion: String?,
    val cliVersion: String?,
) {
    val repoUrl: String get() = if (repo.startsWith("http")) repo else "https://github.com/$repo"
}

data class FeedUpdate(
    val id: String,
    val type: String,
    val appName: String,
    val variantLabel: String,
    val patcher: String,
    val version: String,
    val summary: String,
    val date: String,
    val downloadUrl: String?,
)

data class ClientReleaseInfo(
    val version: String,
    val androidApkUrl: String?,
    val releaseUrl: String?,
)

data class SMediaFeed(
    val repository: String,
    val sourceLabel: String,
    val categories: List<String>,
    val patchers: List<PatcherInfo>,
    val apps: List<StoreApp>,
    val updates: List<FeedUpdate>,
    val clients: ClientReleaseInfo? = null,
    val catalogTotalApps: Int = 0,
    val catalogTotalBundles: Int = 0,
)

data class FullCatalogData(
    val apps: List<StoreApp>,
    val bundles: List<CommunityBundleItem>,
    val categories: List<String>,
)

data class CommunityBundleItem(
    val repo: String,
    val name: String,
    val description: String,
    val patchCount: Int,
    val stars: Int,
    val isOfficial: Boolean = false,
) {
    val githubUrl: String get() = if (repo.startsWith("http")) repo else "https://github.com/$repo"
}
