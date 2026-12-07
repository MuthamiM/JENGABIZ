package com.dukaledger.duka_ledger

import android.Manifest
import android.app.DownloadManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.Os
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest

object AppUpdateDownloadHelper {
    const val ACTION_INSTALL_READY_UPDATE = "com.dukaledger.duka_ledger.INSTALL_READY_UPDATE"
    const val EXTRA_UPDATE_PATH = "update_path"
    const val EXTRA_VERSION_CODE = "version_code"

    private const val PREFS_NAME = "jengabiz_bg_update"
    private const val KEY_DOWNLOAD_ID = "download_id"
    private const val KEY_VERSION_CODE = "version_code"
    private const val KEY_VERSION_NAME = "version_name"
    private const val KEY_EXPECTED_SHA256 = "expected_sha256"
    private const val KEY_VERIFIED_PATH = "verified_path"
    private const val KEY_LAST_ERROR = "last_error"
    private const val KEY_PENDING_INSTALL_PATH = "pending_install_path"
    private const val TRUSTED_HOST = "jengabiz.mftechnologies.org"
    private const val CHANNEL_ID = "jengabiz_app_updates"
    private const val NOTIFICATION_ID = 7048
    private const val MAX_APK_BYTES = 150L * 1024L * 1024L

    private val lock = Any()

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun updatesDir(context: Context): File =
        File(context.applicationContext.cacheDir, "jengabiz_updates").apply {
            if (!exists()) mkdirs()
            try {
                Os.chmod(canonicalPath, 0b111_000_000)
            } catch (_: Exception) {}
        }

    fun verifiedApkFile(context: Context, versionCode: Int): File =
        File(updatesDir(context), "jengabiz-update-$versionCode.apk")

    private fun verifyFileSha256(file: File, expectedSha256: String): Boolean {
        if (!file.isFile) return false
        val size = file.length()
        if (size <= 0L || size > MAX_APK_BYTES) return false
        return try {
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(65536)
            FileInputStream(file).use { input ->
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    digest.update(buffer, 0, read)
                }
            }
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            actual == expectedSha256.lowercase()
        } catch (_: Exception) {
            false
        }
    }

    private fun cleanDownloadRecord(dm: DownloadManager?, downloadId: Long) {
        if (dm != null && downloadId > 0L) {
            try {
                dm.remove(downloadId)
            } catch (_: Exception) {}
        }
    }

    fun startDownload(
        context: Context,
        url: String,
        versionCode: Int,
        versionName: String,
        expectedSha256: String,
    ): Map<String, Any?> {
        val uri = Uri.parse(url.trim())
        val normalizedHash = expectedSha256.trim().lowercase()
        val validUrl = uri.scheme.equals("https", ignoreCase = true) &&
            uri.host.equals(TRUSTED_HOST, ignoreCase = true) &&
            (uri.path?.endsWith(".apk") == true)
        if (!validUrl || versionCode <= 0 || !Regex("^[a-f0-9]{64}$").matches(normalizedHash)) {
            return mapOf(
                "status" to "failed",
                "progress" to 0.0,
                "error" to "The update download metadata is invalid.",
            )
        }

        val appContext = context.applicationContext
        val existingTarget = verifiedApkFile(appContext, versionCode)
        if (verifyFileSha256(existingTarget, normalizedHash)) {
            prefs(appContext).edit()
                .putInt(KEY_VERSION_CODE, versionCode)
                .putString(KEY_VERSION_NAME, versionName)
                .putString(KEY_EXPECTED_SHA256, normalizedHash)
                .putString(KEY_VERIFIED_PATH, existingTarget.canonicalPath)
                .remove(KEY_LAST_ERROR)
                .apply()
            return mapOf(
                "status" to "completed",
                "progress" to 1.0,
                "path" to existingTarget.canonicalPath,
            )
        }

        val dm = appContext.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
            ?: return mapOf(
                "status" to "failed",
                "progress" to 0.0,
                "error" to "System download service is unavailable.",
            )

        val savedPrefs = prefs(appContext)
        val prevId = savedPrefs.getLong(KEY_DOWNLOAD_ID, -1L)
        val prevCode = savedPrefs.getInt(KEY_VERSION_CODE, -1)
        val prevHash = savedPrefs.getString(KEY_EXPECTED_SHA256, null)

        if (prevId > 0L && prevCode == versionCode && prevHash == normalizedHash) {
            val active = queryDownloadRow(dm, prevId)
            if (active != null && active.status in intArrayOf(
                    DownloadManager.STATUS_PENDING,
                    DownloadManager.STATUS_RUNNING,
                    DownloadManager.STATUS_PAUSED,
                    DownloadManager.STATUS_SUCCESSFUL,
                )
            ) {
                return getStatus(appContext, versionCode, normalizedHash)
            }
        }

        cleanDownloadRecord(dm, prevId)
        val safeTitle = if (versionName.isNotBlank()) "JengaBiz $versionName" else "JengaBiz update"
        val request = DownloadManager.Request(uri)
            .setTitle(safeTitle)
            .setDescription("Downloading app update…")
            .setMimeType("application/vnd.android.package-archive")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setAllowedOverMetered(true)
            .setAllowedOverRoaming(true)
            .addRequestHeader("Accept", "application/vnd.android.package-archive")

        val newId = dm.enqueue(request)
        savedPrefs.edit()
            .putLong(KEY_DOWNLOAD_ID, newId)
            .putInt(KEY_VERSION_CODE, versionCode)
            .putString(KEY_VERSION_NAME, versionName)
            .putString(KEY_EXPECTED_SHA256, normalizedHash)
            .remove(KEY_VERIFIED_PATH)
            .remove(KEY_LAST_ERROR)
            .remove(KEY_PENDING_INSTALL_PATH)
            .apply()

        return getStatus(appContext, versionCode, normalizedHash)
    }

    fun getStatus(
        context: Context,
        versionCode: Int,
        expectedSha256: String,
    ): Map<String, Any?> {
        val appContext = context.applicationContext
        val normalizedHash = expectedSha256.trim().lowercase()
        val verifiedFile = verifiedApkFile(appContext, versionCode)
        val savedPrefs = prefs(appContext)
        val savedVerifiedPath = savedPrefs.getString(KEY_VERIFIED_PATH, null)
        if (savedPrefs.getInt(KEY_VERSION_CODE, -1) == versionCode &&
            savedPrefs.getString(KEY_EXPECTED_SHA256, null) == normalizedHash &&
            savedVerifiedPath == verifiedFile.canonicalPath &&
            verifiedFile.isFile
        ) {
            return mapOf(
                "status" to "completed",
                "progress" to 1.0,
                "path" to verifiedFile.canonicalPath,
            )
        }
        if (verifyFileSha256(verifiedFile, normalizedHash)) {
            savedPrefs.edit()
                .putInt(KEY_VERSION_CODE, versionCode)
                .putString(KEY_EXPECTED_SHA256, normalizedHash)
                .putString(KEY_VERIFIED_PATH, verifiedFile.canonicalPath)
                .remove(KEY_LAST_ERROR)
                .apply()
            return mapOf(
                "status" to "completed",
                "progress" to 1.0,
                "path" to verifiedFile.canonicalPath,
            )
        }

        if (savedPrefs.getInt(KEY_VERSION_CODE, -1) != versionCode ||
            savedPrefs.getString(KEY_EXPECTED_SHA256, null) != normalizedHash
        ) {
            return mapOf("status" to "idle", "progress" to 0.0)
        }

        val lastError = savedPrefs.getString(KEY_LAST_ERROR, null)
        val downloadId = savedPrefs.getLong(KEY_DOWNLOAD_ID, -1L)
        if (downloadId <= 0L) {
            return if (!lastError.isNullOrBlank()) {
                mapOf("status" to "failed", "progress" to 0.0, "error" to lastError)
            } else {
                mapOf("status" to "idle", "progress" to 0.0)
            }
        }

        val dm = appContext.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
            ?: return mapOf("status" to "idle", "progress" to 0.0)
        val row = queryDownloadRow(dm, downloadId)
            ?: return if (!lastError.isNullOrBlank()) {
                mapOf("status" to "failed", "progress" to 0.0, "error" to lastError)
            } else {
                mapOf("status" to "idle", "progress" to 0.0)
            }

        val progress = if (row.totalBytes > 0L) {
            (row.downloadedBytes.toDouble() / row.totalBytes.toDouble()).coerceIn(0.0, 0.99)
        } else {
            0.0
        }

        return when (row.status) {
            DownloadManager.STATUS_PENDING -> mapOf("status" to "running", "progress" to 0.0)
            DownloadManager.STATUS_RUNNING -> mapOf("status" to "running", "progress" to progress)
            DownloadManager.STATUS_PAUSED -> mapOf("status" to "paused", "progress" to progress)
            DownloadManager.STATUS_SUCCESSFUL -> {
                val path = finalizeCompletedDownload(
                    appContext,
                    downloadId,
                    normalizedHash,
                    versionCode,
                )
                if (path != null) {
                    mapOf("status" to "completed", "progress" to 1.0, "path" to path)
                } else {
                    val err = savedPrefs.getString(KEY_LAST_ERROR, null)
                        ?: "The downloaded update did not pass its security check. Please try again."
                    mapOf("status" to "failed", "progress" to 0.0, "error" to err)
                }
            }

            DownloadManager.STATUS_FAILED -> {
                cleanDownloadRecord(dm, downloadId)
                val msg = "Could not download the update. Check your connection and try again."
                savedPrefs.edit()
                    .putLong(KEY_DOWNLOAD_ID, -1L)
                    .putString(KEY_LAST_ERROR, msg)
                    .apply()
                mapOf("status" to "failed", "progress" to 0.0, "error" to msg)
            }

            else -> mapOf("status" to "idle", "progress" to 0.0)
        }
    }

    fun finalizeCompletedDownload(
        context: Context,
        downloadId: Long,
        expectedSha256: String,
        versionCode: Int,
    ): String? = synchronized(lock) {
        val appContext = context.applicationContext
        val normalizedHash = expectedSha256.trim().lowercase()
        val dm = appContext.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
        val target = verifiedApkFile(appContext, versionCode)
        if (verifyFileSha256(target, normalizedHash)) {
            prefs(appContext).edit()
                .putString(KEY_VERIFIED_PATH, target.canonicalPath)
                .remove(KEY_LAST_ERROR)
                .apply()
            cleanDownloadRecord(dm, downloadId)
            return@synchronized target.canonicalPath
        }

        if (dm == null || downloadId <= 0L) return@synchronized null
        val tempFile = File(updatesDir(appContext), "jengabiz-update-$versionCode.tmp")
        return@synchronized try {
            val pfd = dm.openDownloadedFile(downloadId)
                ?: throw IllegalStateException("Downloaded APK descriptor unavailable.")
            val digest = MessageDigest.getInstance("SHA-256")
            var total = 0L
            ParcelFileDescriptor.AutoCloseInputStream(pfd).use { input ->
                FileOutputStream(tempFile).use { output ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        total += read
                        if (total > MAX_APK_BYTES) {
                            throw IllegalStateException("Update file exceeded maximum size.")
                        }
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                    }
                    output.fd.sync()
                }
            }
            val actualHash = digest.digest().joinToString("") { "%02x".format(it) }
            if (total <= 0L || actualHash != normalizedHash) {
                if (tempFile.exists()) tempFile.delete()
                if (target.exists()) target.delete()
                cleanDownloadRecord(dm, downloadId)
                prefs(appContext).edit()
                    .putLong(KEY_DOWNLOAD_ID, -1L)
                    .putString(
                        KEY_LAST_ERROR,
                        "The downloaded update did not pass its security check. Please try again.",
                    )
                    .apply()
                return@synchronized null
            }

            if (target.exists()) target.delete()
            if (!tempFile.renameTo(target)) {
                throw IllegalStateException("Could not finalize verified update APK.")
            }
            try {
                Os.chmod(target.canonicalPath, 0b110_000_000)
            } catch (_: Exception) {}
            cleanDownloadRecord(dm, downloadId)
            prefs(appContext).edit()
                .putLong(KEY_DOWNLOAD_ID, -1L)
                .putString(KEY_VERIFIED_PATH, target.canonicalPath)
                .remove(KEY_LAST_ERROR)
                .apply()
            target.canonicalPath
        } catch (_: Exception) {
            if (tempFile.exists()) tempFile.delete()
            cleanDownloadRecord(dm, downloadId)
            prefs(appContext).edit()
                .putLong(KEY_DOWNLOAD_ID, -1L)
                .putString(
                    KEY_LAST_ERROR,
                    "Could not verify the downloaded update. Please try again.",
                )
                .apply()
            null
        }
    }

    fun handleBackgroundDownloadComplete(context: Context, completedId: Long) {
        val appContext = context.applicationContext
        val savedPrefs = prefs(appContext)
        val savedId = savedPrefs.getLong(KEY_DOWNLOAD_ID, -1L)
        if (completedId <= 0L || savedId != completedId) return

        val versionCode = savedPrefs.getInt(KEY_VERSION_CODE, -1)
        val versionName = savedPrefs.getString(KEY_VERSION_NAME, "") ?: ""
        val expectedHash = savedPrefs.getString(KEY_EXPECTED_SHA256, null) ?: return
        if (versionCode <= 0) return

        val dm = appContext.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager ?: return
        val row = queryDownloadRow(dm, completedId) ?: return
        if (row.status != DownloadManager.STATUS_SUCCESSFUL) {
            if (row.status == DownloadManager.STATUS_FAILED) {
                cleanDownloadRecord(dm, completedId)
                savedPrefs.edit()
                    .putLong(KEY_DOWNLOAD_ID, -1L)
                    .putString(KEY_LAST_ERROR, "Could not download the update. Check your connection and try again.")
                    .apply()
            }
            return
        }

        val verifiedPath = finalizeCompletedDownload(appContext, completedId, expectedHash, versionCode)
            ?: return
        savedPrefs.edit().putString(KEY_PENDING_INSTALL_PATH, verifiedPath).apply()
        showReadyToInstallNotification(appContext, versionCode, versionName, verifiedPath)
    }

    fun consumePendingInstallPath(context: Context): String? {
        val savedPrefs = prefs(context)
        val rawPath = savedPrefs.getString(KEY_PENDING_INSTALL_PATH, null) ?: return null
        savedPrefs.edit().remove(KEY_PENDING_INSTALL_PATH).apply()
        val versionCode = savedPrefs.getInt(KEY_VERSION_CODE, -1)
        val expectedHash = savedPrefs.getString(KEY_EXPECTED_SHA256, null) ?: return null
        val file = File(rawPath)
        val cacheRoot = updatesDir(context).canonicalPath + File.separator
        if (!file.canonicalPath.startsWith(cacheRoot) ||
            versionCode <= 0 ||
            !verifyFileSha256(file, expectedHash)
        ) {
            return null
        }
        return file.canonicalPath
    }

    private fun showReadyToInstallNotification(
        context: Context,
        versionCode: Int,
        versionName: String,
        verifiedPath: String,
    ) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "App updates",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "Notifications when downloaded JengaBiz updates are ready to install."
            }
            manager.createNotificationChannel(channel)
        }

        val launchIntent = Intent(context, MainActivity::class.java).apply {
            action = ACTION_INSTALL_READY_UPDATE
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_VERSION_CODE, versionCode)
            putExtra(EXTRA_UPDATE_PATH, verifiedPath)
        }
        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
        val pendingIntent = PendingIntent.getActivity(
            context,
            NOTIFICATION_ID,
            launchIntent,
            pendingFlags,
        )
        val title = if (versionName.isNotBlank()) {
            "JengaBiz $versionName is ready"
        } else {
            "JengaBiz update is ready"
        }
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText("Tap to install the verified update.")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()
        try {
            manager.notify(NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {}
    }

    private data class DownloadRow(
        val status: Int,
        val downloadedBytes: Long,
        val totalBytes: Long,
    )

    private fun queryDownloadRow(dm: DownloadManager, downloadId: Long): DownloadRow? {
        val query = DownloadManager.Query().setFilterById(downloadId)
        dm.query(query)?.use { cursor ->
            if (!cursor.moveToFirst()) return null
            val statusIdx = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS)
            val downloadedIdx = cursor.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
            val totalIdx = cursor.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
            val status = if (statusIdx >= 0) cursor.getInt(statusIdx) else DownloadManager.STATUS_FAILED
            val downloaded = if (downloadedIdx >= 0) cursor.getLong(downloadedIdx) else 0L
            val total = if (totalIdx >= 0) cursor.getLong(totalIdx) else -1L
            return DownloadRow(status, downloaded, total)
        }
        return null
    }
}

class AppUpdateDownloadReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != DownloadManager.ACTION_DOWNLOAD_COMPLETE) return
        val completedId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L)
        if (completedId <= 0L) return
        val pendingResult = goAsync()
        Thread {
            try {
                AppUpdateDownloadHelper.handleBackgroundDownloadComplete(context, completedId)
            } finally {
                pendingResult.finish()
            }
        }.start()
    }
}
