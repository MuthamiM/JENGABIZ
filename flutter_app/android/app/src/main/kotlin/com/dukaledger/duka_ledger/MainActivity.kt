package com.dukaledger.duka_ledger

import android.Manifest
import android.content.ClipData
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Debug
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.Os
import android.util.Base64
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterFragmentActivity() {
    private var pendingSmsPermissionResult: MethodChannel.Result? = null
    private val SMS_PERMISSION_REQ_CODE = 4041

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleReadyUpdateIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleReadyUpdateIntent(intent)
    }

    private fun handleReadyUpdateIntent(incomingIntent: Intent?) {
        if (incomingIntent?.action != AppUpdateDownloadHelper.ACTION_INSTALL_READY_UPDATE) return
        Thread {
            val verifiedPath = AppUpdateDownloadHelper.consumePendingInstallPath(this) ?: return@Thread
            if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
                return@Thread
            }
            runOnUiThread {
                try {
                    launchApkInstaller(verifiedPath)
                } catch (_: Exception) {}
            }
        }.start()
    }

    private fun launchApkInstaller(rawPath: String) {
        val apk = File(rawPath).canonicalFile
        val cacheRoot = File(cacheDir, "jengabiz_updates").canonicalPath + File.separator
        if (!apk.path.startsWith(cacheRoot) ||
            !apk.isFile ||
            apk.extension.lowercase() != "apk"
        ) {
            throw IllegalArgumentException("Invalid update file.")
        }
        val uri = FileProvider.getUriForFile(
            this,
            "$packageName.fileprovider",
            apk,
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            clipData = ClipData.newUri(contentResolver, "JengaBiz update", uri)
        }
        startActivity(intent)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == SMS_PERMISSION_REQ_CODE) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            pendingSmsPermissionResult?.success(granted)
            pendingSmsPermissionResult = null
        }
    }

    private fun readMpesaMessages(limit: Int): List<Map<String, Any?>> {
        val list = mutableListOf<Map<String, Any?>>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) {
            return list
        }
        val uri = Uri.parse("content://sms/inbox")
        val projection = arrayOf("_id", "address", "body", "date")
        val selection = "address LIKE '%MPESA%' OR address LIKE '%M-PESA%' OR address LIKE '%SAFARICOM%' OR body LIKE '%MPESA%' OR body LIKE '%M-PESA%'"
        val sortOrder = "date DESC LIMIT $limit"

        try {
            contentResolver.query(uri, projection, selection, null, sortOrder)?.use { cursor ->
                val idCol = cursor.getColumnIndex("_id")
                val addressCol = cursor.getColumnIndex("address")
                val bodyCol = cursor.getColumnIndex("body")
                val dateCol = cursor.getColumnIndex("date")

                while (cursor.moveToNext()) {
                    val address = if (addressCol >= 0) cursor.getString(addressCol) ?: "" else ""
                    val body = if (bodyCol >= 0) cursor.getString(bodyCol) ?: "" else ""
                    val date = if (dateCol >= 0) cursor.getLong(dateCol) else 0L
                    val id = if (idCol >= 0) cursor.getLong(idCol) else 0L

                    // STRICT PRIVACY CHECK: Only keep genuine M-Pesa transaction SMS
                    val normAddr = address.uppercase().replace("-", "")
                    val isMpesaSender = normAddr.contains("MPESA") || normAddr.contains("SAFARICOM")
                    val isMpesaBody = body.contains("Confirmed.", ignoreCase = true) &&
                        (body.contains("Ksh", ignoreCase = true) || body.contains("received", ignoreCase = true) || body.contains("sent", ignoreCase = true))

                    if (isMpesaSender || isMpesaBody) {
                        list.add(
                            mapOf(
                                "id" to id.toString(),
                                "address" to address,
                                "body" to body,
                                "date" to date
                            )
                        )
                    }
                }
            }
        } catch (_: Exception) {}
        return list
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.dukaledger.duka_ledger/app_update",
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "getAppVersion" -> {
                    try {
                        @Suppress("DEPRECATION")
                        val info = packageManager.getPackageInfo(packageName, 0)
                        val versionCode = if (Build.VERSION.SDK_INT >= 28) {
                            info.longVersionCode
                        } else {
                            @Suppress("DEPRECATION")
                            info.versionCode.toLong()
                        }
                        result.success(
                            mapOf(
                                "versionName" to (info.versionName ?: "Unknown"),
                                "versionCode" to versionCode,
                            ),
                        )
                    } catch (_: Exception) {
                        result.error(
                            "app_info_unavailable",
                            "Unable to read the installed app version.",
                            null,
                        )
                    }
                }

                "canInstallApk" -> {
                    result.success(
                        Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls(),
                    )
                }

                "openInstallSettings" -> {
                    try {
                        if (Build.VERSION.SDK_INT >= 26) {
                            startActivity(
                                Intent(
                                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:$packageName"),
                                ),
                            )
                        }
                        result.success(null)
                    } catch (_: Exception) {
                        result.error(
                            "install_settings_unavailable",
                            "Unable to open Android install settings.",
                            null,
                        )
                    }
                }

                "startBackgroundDownload" -> {
                    val url = call.argument<String>("url") ?: ""
                    val versionCode = (call.argument<Number>("versionCode"))?.toInt() ?: 0
                    val versionName = call.argument<String>("versionName") ?: ""
                    val sha256 = call.argument<String>("sha256") ?: ""
                    Thread {
                        val status = AppUpdateDownloadHelper.startDownload(
                            this,
                            url,
                            versionCode,
                            versionName,
                            sha256,
                        )
                        runOnUiThread { result.success(status) }
                    }.start()
                }

                "getBackgroundDownloadStatus" -> {
                    val versionCode = (call.argument<Number>("versionCode"))?.toInt() ?: 0
                    val sha256 = call.argument<String>("sha256") ?: ""
                    Thread {
                        val status = AppUpdateDownloadHelper.getStatus(this, versionCode, sha256)
                        runOnUiThread { result.success(status) }
                    }.start()
                }

                "consumePendingInstallPath" -> {
                    Thread {
                        val path = AppUpdateDownloadHelper.consumePendingInstallPath(this)
                        runOnUiThread { result.success(path) }
                    }.start()
                }

                "installApk" -> {
                    try {
                        val rawPath = call.argument<String>("path")
                            ?: throw IllegalArgumentException("Missing update file path.")
                        if (Build.VERSION.SDK_INT >= 26 &&
                            !packageManager.canRequestPackageInstalls()
                        ) {
                            result.error(
                                "install_permission_required",
                                "Allow JengaBiz to install updates in Android settings.",
                                null,
                            )
                            return@setMethodCallHandler
                        }
                        launchApkInstaller(rawPath)
                        result.success(null)
                    } catch (_: Exception) {
                        result.error(
                            "apk_install_failed",
                            "Android could not open the verified update installer.",
                            null,
                        )
                    }
                }

                else -> result.notImplemented()
            }
        }

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.dukaledger.duka_ledger/widget",
        ).setMethodCallHandler { call, result ->
            if (call.method == "refresh") {
                try {
                    JengaBizStockWidgetProvider.refreshWidgets(applicationContext)
                    result.success(null)
                } catch (_: Exception) {
                    result.error(
                        "widget_refresh_failed",
                        "Unable to refresh the stock widget.",
                        null,
                    )
                }
            } else {
                result.notImplemented()
            }
        }

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.dukaledger.duka_ledger/mpesa_sms",
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "hasPermission" -> {
                    val granted = ContextCompat.checkSelfPermission(
                        this,
                        Manifest.permission.READ_SMS
                    ) == PackageManager.PERMISSION_GRANTED
                    result.success(granted)
                }

                "requestPermission" -> {
                    if (ContextCompat.checkSelfPermission(
                            this,
                            Manifest.permission.READ_SMS
                        ) == PackageManager.PERMISSION_GRANTED
                    ) {
                        result.success(true)
                        return@setMethodCallHandler
                    }
                    pendingSmsPermissionResult = result
                    ActivityCompat.requestPermissions(
                        this,
                        arrayOf(Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS),
                        SMS_PERMISSION_REQ_CODE
                    )
                }

                "readMpesaMessages" -> {
                    val limit = (call.argument<Int>("limit") ?: 50).coerceIn(1, 200)
                    try {
                        val messages = readMpesaMessages(limit)
                        result.success(messages)
                    } catch (e: Exception) {
                        result.error("read_sms_failed", e.message, null)
                    }
                }

                else -> result.notImplemented()
            }
        }

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.dukaledger.duka_ledger/security",
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "encrypt" -> {
                    val plaintext = call.argument<String>("plaintext")
                    if (plaintext == null) {
                        result.error("invalid_args", "Missing plaintext payload.", null)
                        return@setMethodCallHandler
                    }
                    try {
                        result.success(encryptWithKeystore(plaintext))
                    } catch (e: Exception) {
                        result.error("keystore_encrypt_failed", e.message, null)
                    }
                }

                "decrypt" -> {
                    val envelope = call.argument<String>("envelope")
                    if (envelope == null) {
                        result.error("invalid_args", "Missing encrypted envelope.", null)
                        return@setMethodCallHandler
                    }
                    try {
                        result.success(decryptWithKeystore(envelope))
                    } catch (e: Exception) {
                        result.error("keystore_decrypt_failed", e.message, null)
                    }
                }

                "enforcePrivatePermissions" -> {
                    val rawPath = call.argument<String>("path")
                    if (rawPath.isNullOrBlank()) {
                        result.success(false)
                        return@setMethodCallHandler
                    }
                    try {
                        result.success(applySandboxPermissions(rawPath))
                    } catch (_: Exception) {
                        result.success(false)
                    }
                }

                "getSecurityStatus" -> {
                    result.success(collectSecurityStatus())
                }

                else -> result.notImplemented()
            }
        }
    }

    private fun getOrCreateVaultKey(): SecretKey {
        val alias = "jengabiz_vault_master_v1"
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = keyStore.getEntry(alias, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun encryptWithKeystore(plaintext: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateVaultKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
        val packed = ByteArray(iv.size + ciphertext.size)
        System.arraycopy(iv, 0, packed, 0, iv.size)
        System.arraycopy(ciphertext, 0, packed, iv.size, ciphertext.size)
        return "aesgcm:v1:${Base64.encodeToString(packed, Base64.NO_WRAP)}"
    }

    private fun decryptWithKeystore(envelope: String): String {
        if (!envelope.startsWith("aesgcm:v1:")) {
            throw IllegalArgumentException("Unsupported envelope format.")
        }
        val packed = Base64.decode(envelope.removePrefix("aesgcm:v1:"), Base64.NO_WRAP)
        if (packed.size <= 12 + 16) {
            throw IllegalArgumentException("Truncated encrypted payload.")
        }
        val iv = packed.copyOfRange(0, 12)
        val ciphertext = packed.copyOfRange(12, packed.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateVaultKey(), GCMParameterSpec(128, iv))
        val plaintextBytes = cipher.doFinal(ciphertext)
        return String(plaintextBytes, StandardCharsets.UTF_8)
    }

    private fun applySandboxPermissions(rawPath: String): Boolean {
        val target = File(rawPath).canonicalFile
        val dataRoot = applicationContext.dataDir.canonicalPath
        if (!target.path.startsWith(dataRoot + File.separator) && target.path != dataRoot) {
            return false
        }
        if (!target.exists()) return false
        val mode = if (target.isDirectory) 0b111_000_000 else 0b110_000_000 // 0700 or 0600
        Os.chmod(target.path, mode)
        return true
    }

    private fun collectSecurityStatus(): Map<String, Any> {
        val reasons = mutableListOf<String>()
        val debuggerAttached = Debug.isDebuggerConnected() || Debug.waitingForDebugger()
        if (debuggerAttached) reasons.add("debugger_attached")

        val debuggableApp = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (debuggableApp) reasons.add("debuggable_build")

        val rootIndicators = listOf(
            "/system/bin/su",
            "/system/xbin/su",
            "/sbin/su",
            "/su/bin/su",
            "/vendor/bin/su",
            "/data/local/xbin/su",
            "/data/local/bin/su",
            "/system/app/Superuser.apk",
            "/sbin/.magisk",
            "/data/adb/magisk",
            "/data/adb/ksu",
            "/data/adb/ksud",
            "/data/adb/ap",
        )
        val hasRootBinary = rootIndicators.any { path -> File(path).exists() }
        val hasTestKeys = Build.TAGS?.contains("test-keys") == true
        val roDebuggable = try {
            val process = Runtime.getRuntime().exec(arrayOf("getprop", "ro.debuggable"))
            process.inputStream.bufferedReader().readText().trim() == "1"
        } catch (_: Exception) {
            false
        }
        val isRooted = hasRootBinary || hasTestKeys || roDebuggable
        if (hasRootBinary) reasons.add("root_binary_detected")
        if (hasTestKeys) reasons.add("test_keys_build")
        if (roDebuggable) reasons.add("ro_debuggable_enabled")

        return mapOf(
            "isRooted" to isRooted,
            "isDebuggerAttached" to debuggerAttached,
            "isDebuggableApp" to debuggableApp,
            "reasons" to reasons,
        )
    }
}
