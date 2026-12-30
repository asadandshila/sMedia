package com.smedia.manager.data

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

object SMediaRepository {
    private const val CATALOG_URL = "https://morphe-patches.software/data/catalog.json"
    private const val PREFS_NAME = "smedia_prefs_v2"
    private const val KEY_GITHUB_REPO = "github_repo"
    private const val KEY_MANIFEST_URL = "manifest_url"
    private const val KEY_GITHUB_TOKEN = "github_token"
    private const val KEY_DARK_THEME = "dark_theme"

    fun getGithubRepo(context: Context): String =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_GITHUB_REPO, "asadandshila/sMedia") ?: "asadandshila/sMedia"

    fun getManifestUrl(context: Context): String =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_MANIFEST_URL, "") ?: ""

    fun getGithubToken(context: Context): String =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_GITHUB_TOKEN, "") ?: ""

    fun savePipelineSettings(context: Context, repo: String, manifestUrl: String, token: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putString(KEY_GITHUB_REPO, repo.trim().removePrefix("https://github.com/").trimEnd('/'))
            .putString(KEY_MANIFEST_URL, manifestUrl.trim())
            .putString(KEY_GITHUB_TOKEN, token.trim())
            .apply()
    }

    fun isDarkTheme(context: Context): Boolean =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_DARK_THEME, true)

    fun setDarkTheme(context: Context, dark: Boolean) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit().putBoolean(KEY_DARK_THEME, dark).apply()
    }

    fun getInstalledVersion(context: Context, packageName: String): String? {
        return try {
            val pm = context.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, 0)
            }
            info.versionName
        } catch (_: Exception) {
            null
        }
    }

    private fun httpGetString(urlStr: String, timeoutMs: Int = 15000, authToken: String = ""): String {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            instanceFollowRedirects = true
            requestMethod = "GET"
            setRequestProperty("User-Agent", "sMedia-Android/2.0")
            if (authToken.isNotBlank()) setRequestProperty("Authorization", "Bearer $authToken")
        }
        try {
            val code = conn.responseCode
            if (code !in 200..299) throw RuntimeException("HTTP $code")
            return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    private fun resolveLatestGithubApk(repo: String, preferredPattern: Regex): Triple<String, String, Long>? {
        return try {
            val latestConn = (URL("https://github.com/$repo/releases/latest").openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = true
                connectTimeout = 10000
                readTimeout = 10000
                setRequestProperty("User-Agent", "sMedia-Android/2.0")
            }
            latestConn.responseCode
            val finalUrl = latestConn.url.toString()
            latestConn.disconnect()
            val tag = Regex("/releases/tag/([^/?#]+)").find(finalUrl)?.groupValues?.get(1) ?: return null
            val html = httpGetString("https://github.com/$repo/releases/expanded_assets/$tag", 10000)
            val matches = Regex("""href="(/[^"]+/releases/download/[^"]+\.apk)"""").findAll(html).map { it.groupValues[1] }.toList()
            val picked = matches.firstOrNull { preferredPattern.containsMatchIn(it) } ?: matches.firstOrNull() ?: return null
            Triple(tag, "https://github.com$picked", 0L)
        } catch (_: Exception) {
            null
        }
    }

    suspend fun loadFeed(context: Context, forceRefresh: Boolean = false): SMediaFeed =
        withContext(Dispatchers.IO) {
            val repo = getGithubRepo(context)
            val customUrl = getManifestUrl(context)
            val token = getGithubToken(context)
            val cacheFile = File(context.cacheDir, "smedia-manifest-v2.json")

            val candidates = mutableListOf<Pair<String, String>>()
            if (customUrl.isNotBlank()) candidates.add(customUrl to "Custom URL")
            if (repo.isNotBlank() && repo.contains("/") && !repo.contains("YOUR_GITHUB_USERNAME")) {
                candidates.add("https://raw.githubusercontent.com/$repo/main/apps/web/public/smedia-manifest.json" to "$repo (main)")
                candidates.add("https://github.com/$repo/releases/download/builds-latest/smedia-manifest.json" to "$repo (builds-latest)")
            }

            if (forceRefresh || !cacheFile.exists() || cacheFile.length() < 100) {
                for ((url, label) in candidates) {
                    try {
                        val json = httpGetString(url, 15000, if (url.contains("api.github")) token else "")
                        val obj = JSONObject(json)
                        if (obj.has("apps")) {
                            cacheFile.writeText(json, Charsets.UTF_8)
                            return@withContext parseManifest(context, obj, label)
                        }
                    } catch (_: Exception) {
                        // Try next source
                    }
                }
            }

            if (cacheFile.exists() && cacheFile.length() > 100) {
                try {
                    return@withContext parseManifest(context, JSONObject(cacheFile.readText(Charsets.UTF_8)), "Cached feed")
                } catch (_: Exception) {
                    // Fallback below
                }
            }

            // Built-in standalone fallback with live GitHub Release APKs for companions!
            buildStandaloneDefaultFeed(context)
        }

    private fun parseManifest(context: Context, root: JSONObject, sourceLabel: String): SMediaFeed {
        val cats = mutableListOf<String>()
        root.optJSONArray("categories")?.let { arr ->
            for (i in 0 until arr.length()) cats.add(arr.optString(i))
        }
        val patchers = mutableListOf<PatcherInfo>()
        root.optJSONArray("patchers")?.let { arr ->
            for (i in 0 until arr.length()) {
                val p = arr.optJSONObject(i) ?: continue
                patchers.add(
                    PatcherInfo(
                        id = p.optString("id"),
                        name = p.optString("name"),
                        description = p.optString("description"),
                        repo = p.optString("repo"),
                        latestVersion = p.optString("latestVersion").takeIf { it.isNotBlank() && it != "null" },
                        cliVersion = p.optString("cliVersion").takeIf { it.isNotBlank() && it != "null" },
                    )
                )
            }
        }
        val apps = mutableListOf<StoreApp>()
        root.optJSONArray("apps")?.let { arr ->
            for (i in 0 until arr.length()) {
                val a = arr.optJSONObject(i) ?: continue
                val pkg = a.optString("packageName")
                val patchedPkg = a.optString("patchedPackageName").takeIf { it.isNotBlank() && it != "null" }
                val isSideBySide = a.optBoolean("sideBySide", false) || (patchedPkg != null && patchedPkg != pkg)
                val variants = mutableListOf<ManifestVariant>()
                a.optJSONArray("variants")?.let { varr ->
                    for (j in 0 until varr.length()) {
                        val v = varr.optJSONObject(j) ?: continue
                        val feats = mutableListOf<String>()
                        v.optJSONArray("features")?.let { fa ->
                            for (k in 0 until fa.length()) feats.add(fa.optString(k))
                        }
                        val vAbis = mutableListOf<String>()
                        v.optJSONArray("abis")?.let { aa ->
                            for (k in 0 until aa.length()) vAbis.add(aa.optString(k))
                        }
                        variants.add(
                            ManifestVariant(
                                id = v.optString("id"),
                                label = v.optString("label"),
                                patcher = v.optString("patcher"),
                                features = feats,
                                status = v.optString("status", "awaiting-stock-apk"),
                                version = v.optString("version", "latest"),
                                fileName = v.optString("fileName").takeIf { it.isNotBlank() && it != "null" },
                                fileSize = v.optLong("fileSize", 0L),
                                sha256 = v.optString("sha256").takeIf { it.isNotBlank() && it != "null" },
                                downloadUrl = v.optString("downloadUrl").takeIf { it.isNotBlank() && it != "null" },
                                builtAt = v.optString("builtAt").takeIf { it.isNotBlank() && it != "null" },
                                patchedPackageName = v.optString("patchedPackageName").takeIf { it.isNotBlank() && it != "null" },
                                sideBySide = v.optBoolean("sideBySide", isSideBySide),
                                abis = vAbis,
                                signatureVerified = v.optBoolean("signatureVerified", false),
                            )
                        )
                    }
                }
                val resolvedPatched = variants.firstOrNull { it.status == "ready" }?.patchedPackageName ?: patchedPkg
                val installedPatched = sequenceOf(
                    resolvedPatched,
                    patchedPkg,
                    if (patchedPkg != null && !patchedPkg.startsWith("app.morphe.")) "app.morphe.$patchedPkg" else null,
                ).filterNotNull().filter { it != pkg }.mapNotNull { getInstalledVersion(context, it) }.firstOrNull()
                apps.add(
                    StoreApp(
                        id = a.optString("id"),
                        packageName = pkg,
                        patchedPackageName = resolvedPatched,
                        sideBySide = resolvedPatched != null && resolvedPatched != pkg,
                        name = a.optString("name"),
                        category = a.optString("category"),
                        description = a.optString("description"),
                        iconUrl = a.optString("iconUrl").takeIf { it.isNotBlank() && it != "null" },
                        recommendedVersion = a.optString("recommendedVersion").takeIf { it.isNotBlank() && it != "null" },
                        apkMirrorUrl = a.optString("apkMirrorUrl", "https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s=$pkg"),
                        apkPureUrl = a.optString("apkPureUrl", "https://apkpure.com/search?q=$pkg"),
                        variants = variants,
                        installedVersion = getInstalledVersion(context, pkg),
                        patchedInstalledVersion = installedPatched,
                    )
                )
            }
        }
        val updates = mutableListOf<FeedUpdate>()
        root.optJSONArray("updates")?.let { arr ->
            for (i in 0 until arr.length()) {
                val u = arr.optJSONObject(i) ?: continue
                updates.add(
                    FeedUpdate(
                        id = u.optString("id"),
                        type = u.optString("type"),
                        appName = u.optString("appName"),
                        variantLabel = u.optString("variantLabel"),
                        patcher = u.optString("patcher"),
                        version = u.optString("version"),
                        summary = u.optString("summary"),
                        date = u.optString("date"),
                        downloadUrl = u.optString("downloadUrl").takeIf { it.isNotBlank() && it != "null" },
                    )
                )
            }
        }
        val clientsObj = root.optJSONObject("clients")?.let { c ->
            ClientReleaseInfo(
                version = c.optString("version", "2.9.0").removePrefix("v"),
                androidApkUrl = c.optString("androidApkUrl").takeIf { it.isNotBlank() && it != "null" },
                releaseUrl = c.optString("releaseUrl").takeIf { it.isNotBlank() && it != "null" },
            )
        }
        root.optJSONArray("customBuilds")?.let { cbArr ->
            for (i in 0 until cbArr.length()) {
                val cb = cbArr.optJSONObject(i) ?: continue
                val dl = cb.optString("downloadUrl").takeIf { it.isNotBlank() && it != "null" } ?: continue
                val cid = cb.optString("id", "custom-$i")
                val cname = cb.optString("name", cid)
                val cver = cb.optString("version", "custom")
                val cfile = cb.optString("fileName").takeIf { it.isNotBlank() && it != "null" }
                apps.add(
                    StoreApp(
                        id = "custom-$cid-$i",
                        packageName = "custom.$cid",
                        name = "$cname (Custom)",
                        category = "Custom",
                        description = "On-demand custom APK built via GitHub Actions.",
                        iconUrl = null,
                        recommendedVersion = cver,
                        apkMirrorUrl = dl,
                        apkPureUrl = dl,
                        variants = listOf(
                            ManifestVariant(
                                id = "custom",
                                label = "Custom Build",
                                patcher = "universal",
                                features = listOf("Custom Build"),
                                status = "ready",
                                version = cver,
                                fileName = cfile,
                                fileSize = cb.optLong("fileSize", 0L),
                                sha256 = null,
                                downloadUrl = dl,
                                builtAt = cb.optString("builtAt").takeIf { it.isNotBlank() && it != "null" },
                            )
                        ),
                    )
                )
            }
        }
        return SMediaFeed(
            repository = root.optString("repository"),
            sourceLabel = sourceLabel,
            categories = cats.ifEmpty { listOf("Video", "Music", "Social", "Productivity", "Companions") },
            patchers = patchers,
            apps = apps,
            updates = updates,
            clients = clientsObj,
        )
    }

    private fun buildStandaloneDefaultFeed(context: Context): SMediaFeed {
        val microg = resolveLatestGithubApk("MorpheApp/morphe-microg", Regex("arm64-v8a\\.apk$", RegexOption.IGNORE_CASE))
        val gmscore = resolveLatestGithubApk("ReVanced/GmsCore", Regex("signed\\.apk$", RegexOption.IGNORE_CASE))

        fun companionApp(
            id: String,
            pkg: String,
            name: String,
            desc: String,
            patcher: String,
            rel: Triple<String, String, Long>?,
        ): StoreApp = StoreApp(
            id = id,
            packageName = pkg,
            name = name,
            category = "Companions",
            description = desc,
            iconUrl = null,
            recommendedVersion = rel?.first ?: "latest",
            apkMirrorUrl = "https://github.com/MorpheApp/morphe-microg/releases",
            apkPureUrl = "https://github.com/ReVanced/GmsCore/releases",
            installedVersion = getInstalledVersion(context, pkg),
            variants = listOf(
                ManifestVariant(
                    id = patcher,
                    label = "Official Release",
                    patcher = patcher,
                    features = listOf("Google Account Sign-In", "Non-root GMS"),
                    status = if (rel != null) "ready" else "awaiting-stock-apk",
                    version = rel?.first ?: "latest",
                    fileName = rel?.second?.substringAfterLast('/'),
                    fileSize = rel?.third ?: 0L,
                    sha256 = null,
                    downloadUrl = rel?.second,
                    builtAt = null,
                )
            ),
        )

        fun awaitingApp(id: String, pkg: String, name: String, cat: String, desc: String, patcher: String, mirror: String, pure: String) =
            StoreApp(
                id = id,
                packageName = pkg,
                name = name,
                category = cat,
                description = desc,
                iconUrl = null,
                recommendedVersion = "latest",
                apkMirrorUrl = mirror,
                apkPureUrl = pure,
                installedVersion = getInstalledVersion(context, pkg),
                variants = listOf(
                    ManifestVariant(
                        id = "universal",
                        label = "Universal Merged",
                        patcher = patcher,
                        features = listOf("Ad-free", "Top community tweaks", "GitHub Actions CI"),
                        status = "awaiting-stock-apk",
                        version = "latest",
                        fileName = null,
                        fileSize = 0L,
                        sha256 = null,
                        downloadUrl = null,
                        builtAt = null,
                    )
                ),
            )

        val apps = listOf(
            companionApp("morphe-microg", "app.morphe.android.gms", "Morphe MicroG", "Google Services companion for Morphe patched apps.", "morphe", microg),
            companionApp("revanced-gmscore", "app.revanced.android.gms", "ReVanced GmsCore", "Google Services companion for ReVanced patched apps.", "revanced", gmscore),
            awaitingApp("youtube", "com.google.android.youtube", "YouTube", "Video", "Ad-free YouTube with SponsorBlock, Return Dislike, and AMOLED.", "universal", "https://www.apkmirror.com/apk/google-inc/youtube/", "https://apkpure.com/youtube/com.google.android.youtube"),
            awaitingApp("youtube-music", "com.google.android.apps.youtube.music", "YouTube Music", "Music", "Ad-free YouTube Music with background play and repeat.", "universal", "https://www.apkmirror.com/apk/google-inc/youtube-music/", "https://apkpure.com/youtube-music/com.google.android.apps.youtube.music"),
            awaitingApp("reddit", "com.reddit.frontpage", "Reddit", "Social", "Ad-free Reddit feed with sanitized links and telemetry stripped.", "universal", "https://www.apkmirror.com/apk/redditinc/reddit/", "https://apkpure.com/reddit/com.reddit.frontpage"),
            awaitingApp("tiktok", "com.zhiliaoapp.musically", "TikTok", "Video", "Watermark-free downloads and no feed ads.", "universal", "https://www.apkmirror.com/apk/tiktok-pte-ltd/tik-tok-including-musical-ly/", "https://apkpure.com/tiktok-short-videos-live/com.zhiliaoapp.musically"),
            awaitingApp("spotify", "com.spotify.music", "Spotify", "Music", "Cleaner Spotify UI with custom themes.", "revanced", "https://www.apkmirror.com/apk/spotify-ab/spotify/", "https://apkpure.com/spotify-music-and-podcasts/com.spotify.music"),
            awaitingApp("twitter", "com.twitter.android", "X (Twitter)", "Social", "Hide promoted tweets and download media.", "universal", "https://www.apkmirror.com/apk/x-corp/twitter/", "https://apkpure.com/x/com.twitter.android"),
        )

        return SMediaFeed(
            repository = "",
            sourceLabel = "Direct GitHub Releases",
            categories = listOf("Video", "Music", "Social", "Productivity", "Companions"),
            patchers = listOf(
                PatcherInfo("universal", "Universal Merged", "Combines official Morphe, ReVanced, and community bundles.", "MorpheApp/morphe-patches", null, null),
                PatcherInfo("morphe", "Morphe Official", "Official Morphe patcher CLI and .mpp bundle.", "MorpheApp/morphe-patches", null, null),
                PatcherInfo("revanced", "ReVanced Official", "Official ReVanced patcher CLI and .rvp bundle.", "ReVanced/revanced-patches", null, null),
            ),
            apps = apps,
            updates = listOfNotNull(
                microg?.let { FeedUpdate("mg", "companion-release", "Morphe MicroG", "Official", "morphe", it.first, "Latest release ready for direct install.", "Live", it.second) },
                gmscore?.let { FeedUpdate("gms", "companion-release", "ReVanced GmsCore", "Official", "revanced", it.first, "Latest release ready for direct install.", "Live", it.second) },
            ),
        )
    }

    suspend fun loadFullCatalog(context: Context, forceRefresh: Boolean = false): FullCatalogData =
        withContext(Dispatchers.IO) {
            val repo = getGithubRepo(context)
            val cacheFile = File(context.cacheDir, "smedia-apps-catalog-v2.json")
            val candidates = mutableListOf<String>()
            if (repo.isNotBlank() && repo.contains("/") && !repo.contains("YOUR_GITHUB_USERNAME")) {
                candidates.add("https://raw.githubusercontent.com/$repo/main/apps/web/public/apps-catalog.json")
            }
            candidates.add("https://smedia-b1a24b0e.reverhost.com/apps-catalog.json")
            candidates.add("https://asadandshila.github.io/sMedia/apps-catalog.json")

            var raw: String? = null
            if (!forceRefresh && cacheFile.exists() && cacheFile.length() > 10_000 &&
                System.currentTimeMillis() - cacheFile.lastModified() < 30 * 60 * 1000
            ) {
                raw = cacheFile.readText(Charsets.UTF_8)
            }
            if (raw == null) {
                for (url in candidates) {
                    try {
                        val dl = httpGetString(url, 25000)
                        if (dl.contains("\"apps\"") && dl.length > 10_000) {
                            cacheFile.writeText(dl, Charsets.UTF_8)
                            raw = dl
                            break
                        }
                    } catch (_: Exception) {
                        // Try next source
                    }
                }
            }
            if (raw == null && cacheFile.exists() && cacheFile.length() > 10_000) {
                raw = cacheFile.readText(Charsets.UTF_8)
            }
            if (raw == null) {
                return@withContext FullCatalogData(emptyList(), emptyList(), emptyList())
            }

            val root = JSONObject(raw)
            val cats = mutableListOf<String>()
            root.optJSONArray("categories")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i)
                    val name = obj?.optString("name") ?: continue
                    if (name.isNotBlank()) cats.add(name)
                }
            }

            val apps = mutableListOf<StoreApp>()
            root.optJSONArray("apps")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val a = arr.optJSONObject(i) ?: continue
                    val pkg = a.optString("p")
                    if (pkg.isBlank()) continue
                    val name = a.optString("n", pkg)
                    val sbs = a.optString("sp").takeIf { it.isNotBlank() }
                    val cat = a.optString("c", "Other")
                    val icon = a.optString("i").takeIf { it.isNotBlank() }
                    val ver = a.optString("v").takeIf { it.isNotBlank() }
                    val bc = a.optInt("bc", 0)
                    val pc = a.optInt("pc", 0)
                    val feat = a.optInt("f", 0) == 1
                    val ins = a.optLong("ins", 0L)
                    val topBundles = mutableListOf<String>()
                    val topBundleRepos = mutableListOf<String>()
                    a.optJSONArray("b")?.let { ba ->
                        for (j in 0 until minOf(ba.length(), 4)) {
                            val bo = ba.optJSONObject(j) ?: continue
                            val br = bo.optString("r")
                            val bn = bo.optString("n").ifBlank { br }
                            if (bn.isNotBlank()) topBundles.add(bn)
                            if (br.isNotBlank() && !br.equals("ReVanced/revanced-patches", true)) topBundleRepos.add(br)
                        }
                    }
                    apps.add(
                        StoreApp(
                            id = "cat-$pkg",
                            packageName = pkg,
                            patchedPackageName = sbs,
                            sideBySide = sbs != null && sbs != pkg,
                            name = name,
                            category = cat,
                            description = "$bc patch bundle(s) • $pc patches",
                            iconUrl = icon,
                            recommendedVersion = ver,
                            apkMirrorUrl = "https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s=$pkg",
                            apkPureUrl = "https://apkpure.com/search?q=$pkg",
                            variants = emptyList(),
                            bundleCount = bc,
                            patchCount = pc,
                            isFeatured = feat,
                            isCatalogOnly = true,
                            topBundles = topBundles,
                            topBundleRepos = topBundleRepos,
                            installs = ins,
                        )
                    )
                }
            }

            val bundles = mutableListOf<CommunityBundleItem>()
            root.optJSONArray("bundles")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val b = arr.optJSONObject(i) ?: continue
                    val bRepo = b.optString("r")
                    if (bRepo.isBlank()) continue
                    bundles.add(
                        CommunityBundleItem(
                            repo = bRepo,
                            name = b.optString("n", bRepo.substringAfter('/')),
                            description = b.optString("d", ""),
                            patchCount = b.optInt("pc", 0),
                            stars = b.optInt("s", 0),
                            isOfficial = b.optInt("o", 0) == 1,
                        )
                    )
                }
            }

            FullCatalogData(apps = apps, bundles = bundles, categories = cats)
        }

    suspend fun fetchCommunityBundles(context: Context): List<CommunityBundleItem> =
        withContext(Dispatchers.IO) {
            val catalog = try { loadFullCatalog(context, false) } catch (_: Exception) { FullCatalogData(emptyList(), emptyList(), emptyList()) }
            if (catalog.bundles.isNotEmpty()) return@withContext catalog.bundles

            val cacheFile = File(context.cacheDir, "morphe-bundles-v2.json")
            val raw = if (cacheFile.exists() && cacheFile.length() > 1000 && System.currentTimeMillis() - cacheFile.lastModified() < 30 * 60 * 1000) {
                cacheFile.readText(Charsets.UTF_8)
            } else {
                val dl = httpGetString(CATALOG_URL, 20000)
                cacheFile.writeText(dl, Charsets.UTF_8)
                dl
            }
            val arr = JSONObject(raw).optJSONArray("bundles") ?: JSONArray()
            val out = mutableListOf(
                CommunityBundleItem("MorpheApp/morphe-patches", "Morphe Official", "Official Morphe patches for YouTube, YouTube Music, and Reddit.", 100, 5000, true),
                CommunityBundleItem("ReVanced/revanced-patches", "ReVanced Official", "Official ReVanced .rvp patches for 60+ Android apps.", 250, 25000, true),
            )
            for (i in 0 until arr.length()) {
                val b = arr.optJSONObject(i) ?: continue
                val repo = b.optString("repo")
                if (repo.isBlank() || repo.equals("MorpheApp/morphe-patches", true)) continue
                out.add(
                    CommunityBundleItem(
                        repo = repo,
                        name = b.optString("name", repo.substringAfter('/')),
                        description = b.optString("repoDescription", ""),
                        patchCount = b.optInt("patchCount", 0),
                        stars = b.optInt("stars", 0),
                    )
                )
            }
            out.sortWith(compareByDescending<CommunityBundleItem> { it.isOfficial }.thenByDescending { it.stars })
            out
        }

    suspend fun triggerGithubBuild(context: Context): String = withContext(Dispatchers.IO) {
        val repo = getGithubRepo(context)
        val token = getGithubToken(context)
        if (repo.isBlank() || token.isBlank()) {
            throw RuntimeException("Set your GitHub repo (owner/repo) and PAT token in Settings first.")
        }
        val conn = (URL("https://api.github.com/repos/$repo/actions/workflows/build-apks.yml/dispatches").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 10000
            readTimeout = 10000
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Content-Type", "application/json")
        }
        try {
            val body = """{"ref":"main","inputs":{"force_rebuild":true}}"""
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            if (conn.responseCode !in 200..299) {
                throw RuntimeException("GitHub API returned HTTP ${conn.responseCode}")
            }
            "Triggered build-apks.yml on $repo"
        } finally {
            conn.disconnect()
        }
    }

    suspend fun downloadApk(
        context: Context,
        url: String,
        fileName: String,
        onProgress: (Int) -> Unit
    ): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "apks").apply { mkdirs() }
        val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val dest = File(dir, safeName)
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15000
            readTimeout = 120000
            instanceFollowRedirects = true
            requestMethod = "GET"
            setRequestProperty("User-Agent", "sMedia-Android/2.0")
        }
        try {
            if (conn.responseCode !in 200..299) throw RuntimeException("Download failed: HTTP ${conn.responseCode}")
            val total = conn.contentLengthLong
            var readTotal = 0L
            conn.inputStream.use { input ->
                dest.outputStream().use { output ->
                    val buf = ByteArray(32 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        readTotal += n
                        if (total > 0) onProgress(((readTotal * 100) / total).toInt().coerceIn(0, 100))
                    }
                }
            }
            onProgress(100)
            dest
        } finally {
            conn.disconnect()
        }
    }

    fun isNewerVersion(current: String, latest: String): Boolean {
        val pa = current.removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
        val pb = latest.removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
        val maxLen = maxOf(pa.size, pb.size)
        for (i in 0 until maxLen) {
            val a = pa.getOrElse(i) { 0 }
            val b = pb.getOrElse(i) { 0 }
            if (b > a) return true
            if (b < a) return false
        }
        return false
    }

    fun formatBytes(bytes: Long): String {
        if (bytes <= 0) return "0 B"
        val units = arrayOf("B", "KB", "MB", "GB")
        var v = bytes.toDouble()
        var i = 0
        while (v >= 1024 && i < units.lastIndex) {
            v /= 1024
            i++
        }
        return if (i == 0) "${v.toInt()} B" else String.format("%.1f %s", v, units[i])
    }
}
