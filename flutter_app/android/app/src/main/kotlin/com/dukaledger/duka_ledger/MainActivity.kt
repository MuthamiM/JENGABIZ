package com.dukaledger.duka_ledger

import android.Manifest
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterFragmentActivity() {
    private var pendingSmsPermissionResult: MethodChannel.Result? = null
    private val SMS_PERMISSION_REQ_CODE = 4041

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

                "installApk" -> {
                    try {
                        val rawPath = call.argument<String>("path")
                            ?: throw IllegalArgumentException("Missing update file path.")
                        val apk = File(rawPath).canonicalFile
                        val cacheRoot =
                            File(cacheDir, "jengabiz_updates").canonicalPath + File.separator
                        if (!apk.path.startsWith(cacheRoot) ||
                            !apk.isFile ||
                            apk.extension.lowercase() != "apk"
                        ) {
                            throw IllegalArgumentException("Invalid update file.")
                        }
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
    }
}
