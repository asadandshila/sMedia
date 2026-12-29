package com.smedia.manager.util

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.provider.Settings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.util.zip.ZipInputStream

data class LocalBundleInfo(
    val displayName: String,
    val format: String, // apk | apkm | apks | xapk
    val packageName: String,
    val appName: String,
    val versionName: String,
    val splitCount: Int,
    val uri: Uri? = null,
    val file: File? = null,
)

object SplitApkInstaller {
    const val ACTION_INSTALL_RESULT = "com.smedia.manager.INSTALL_RESULT"

    fun canInstallPackages(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
    }

    fun openInstallPermissionSettings(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
        }
    }

    fun resolveDisplayName(context: Context, uri: Uri): String {
        return try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            } ?: uri.lastPathSegment ?: "bundle.apk"
        } catch (_: Exception) {
            uri.lastPathSegment ?: "bundle.apk"
        }
    }

    fun detectFormat(name: String): String {
        val lower = name.lowercase()
        return when {
            lower.endsWith(".apkm") -> "apkm"
            lower.endsWith(".apks") -> "apks"
            lower.endsWith(".xapk") -> "xapk"
            else -> "apk"
        }
    }

    private fun openStream(context: Context, info: LocalBundleInfo): InputStream {
        return when {
            info.file != null -> FileInputStream(info.file)
            info.uri != null -> context.contentResolver.openInputStream(info.uri)
                ?: throw RuntimeException("Cannot open selected bundle stream")
            else -> throw RuntimeException("No bundle source provided")
        }
    }

    suspend fun inspect(context: Context, uri: Uri?, file: File? = null): LocalBundleInfo =
        withContext(Dispatchers.IO) {
            val name = file?.name ?: uri?.let { resolveDisplayName(context, it) } ?: "bundle.apk"
            val format = detectFormat(name)
            var appName = name.substringBeforeLast('.')
            var pkgName = "unknown.package"
            var verName = "unknown"
            var splitCount = if (format == "apk") 1 else 0

            val base = LocalBundleInfo(
                displayName = name,
                format = format,
                packageName = pkgName,
                appName = appName,
                versionName = verName,
                splitCount = splitCount,
                uri = uri,
                file = file,
            )

            if (format != "apk") {
                try {
                    openStream(context, base).use { raw ->
                        ZipInputStream(raw.buffered()).use { zis ->
                            var entry = zis.nextEntry
                            while (entry != null) {
                                val entryName = entry.name
                                if (entryName.lowercase().endsWith(".apk")) {
                                    splitCount++
                                } else if (entryName == "info.json" || entryName == "manifest.json") {
                                    val txt = zis.readBytes().toString(Charsets.UTF_8)
                                    val obj = JSONObject(txt)
                                    obj.optString("pname").takeIf { it.isNotBlank() }?.let { pkgName = it }
                                    obj.optString("package_name").takeIf { it.isNotBlank() }?.let { pkgName = it }
                                    obj.optString("app_name").takeIf { it.isNotBlank() }?.let { appName = it }
                                    obj.optString("name").takeIf { it.isNotBlank() }?.let { appName = it }
                                    obj.optString("release_version").takeIf { it.isNotBlank() }?.let { verName = it }
                                    obj.optString("version_name").takeIf { it.isNotBlank() }?.let { verName = it }
                                }
                                zis.closeEntry()
                                entry = zis.nextEntry
                            }
                        }
                    }
                } catch (_: Exception) {
                    // Graceful fallback
                }
            }

            base.copy(
                packageName = pkgName,
                appName = appName,
                versionName = verName,
                splitCount = if (splitCount > 0) splitCount else 1
            )
        }

    /**
     * Installs any standalone .apk OR split bundle (.apkm / .apks / .xapk) using Android's
     * official PackageInstaller.Session API.
     */
    suspend fun installBundle(context: Context, info: LocalBundleInfo): Result<String> =
        withContext(Dispatchers.IO) {
            try {
                val installer = context.packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                if (info.packageName.isNotBlank() && info.packageName != "unknown.package") {
                    params.setAppPackageName(info.packageName)
                }
                if (info.file != null && info.file.length() > 0L) {
                    params.setSize(info.file.length())
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
                val sessionId = installer.createSession(params)
                val session = installer.openSession(sessionId)

                try {
                    var writtenApks = 0
                    if (info.format == "apk") {
                        openStream(context, info).use { inp ->
                            session.openWrite("base.apk", 0, -1).use { out ->
                                inp.copyTo(out, 64 * 1024)
                                session.fsync(out)
                            }
                        }
                        writtenApks = 1
                    } else {
                        openStream(context, info).use { raw ->
                            ZipInputStream(raw.buffered()).use { zis ->
                                var entry = zis.nextEntry
                                var idx = 0
                                while (entry != null) {
                                    val entryName = entry.name
                                    if (!entry.isDirectory && entryName.lowercase().endsWith(".apk")) {
                                        val safeName = "split_${idx}_${entryName.substringAfterLast('/')}"
                                            .replace(Regex("[^a-zA-Z0-9._-]"), "_")
                                        session.openWrite(safeName, 0, -1).use { out ->
                                            zis.copyTo(out, 64 * 1024)
                                            session.fsync(out)
                                        }
                                        writtenApks++
                                        idx++
                                    }
                                    zis.closeEntry()
                                    entry = zis.nextEntry
                                }
                            }
                        }
                    }

                    if (writtenApks == 0) {
                        session.abandon()
                        return@withContext Result.failure(RuntimeException("No .apk files found inside ${info.displayName}"))
                    }

                    val intent = Intent(ACTION_INSTALL_RESULT).apply {
                        setPackage(context.packageName)
                    }
                    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                    val pending = PendingIntent.getBroadcast(context, sessionId, intent, flags)
                    session.commit(pending.intentSender)
                    session.close()
                    Result.success("Installing $writtenApks APK split(s)...")
                } catch (e: Exception) {
                    session.abandon()
                    throw e
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
}
