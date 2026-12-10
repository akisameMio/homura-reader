package com.homura.reader.installer

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
private const val FILE_PROVIDER_SUFFIX = ".fileprovider"
private const val LOCAL_NETWORK_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"

@InvokeArg
class InstallOptions {
  lateinit var path: String
}

@TauriPlugin(permissions = [Permission(strings = [LOCAL_NETWORK_PERMISSION], alias = "localNetwork")])
class AndroidInstallerPlugin(private val activity: Activity) : Plugin(activity) {
  private fun hasLocalNetworkPermission(): Boolean =
    Build.VERSION.SDK_INT < 37 || activity.applicationInfo.targetSdkVersion < 37 ||
      activity.checkSelfPermission(LOCAL_NETWORK_PERMISSION) == PackageManager.PERMISSION_GRANTED

  @Command
  fun checkLocalNetwork(invoke: Invoke) {
    invoke.resolve(JSObject().put("granted", hasLocalNetworkPermission()))
  }

  @Command
  fun requestLocalNetwork(invoke: Invoke) {
    if (hasLocalNetworkPermission()) {
      checkLocalNetwork(invoke)
    } else {
      requestPermissionForAlias("localNetwork", invoke, "onLocalNetworkPermission")
    }
  }

  @PermissionCallback
  fun onLocalNetworkPermission(invoke: Invoke) = checkLocalNetwork(invoke)

  @Command
  fun getSystemProxy(invoke: Invoke) {
    // 返回 null 表示没有可用的直连代理，调用方会回退到系统网络栈。
    val resolved = try {
      val manager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      if (manager != null) {
        val proxy = manager.defaultProxy
          ?: manager.activeNetwork?.let { manager.getLinkProperties(it)?.httpProxy }
        val host = proxy?.host?.trim().orEmpty()
        val port = proxy?.port ?: -1
        if (host.isEmpty() || port !in 1..65535) {
          null
        } else {
          val exclusions = proxy?.exclusionList
            ?.mapNotNull { it?.trim()?.takeIf(String::isNotEmpty) }
            .orEmpty()
          Triple(host, port, exclusions)
        }
      } else {
        readJvmProxyProperties()
      }
    } catch (_: Exception) {
      readJvmProxyProperties()
    }

    if (resolved == null) {
      invoke.resolve()
      return
    }
    val (host, port, exclusions) = resolved
    val result = JSObject().put("host", host).put("port", port)
    if (exclusions.isNotEmpty()) {
      result.put("exclusions", JSArray(exclusions))
    }
    invoke.resolve(result)
  }

  private fun readJvmProxyProperties(): Triple<String, Int, List<String>>? {
    return try {
      val hostPort = listOf("https", "http").firstNotNullOfOrNull { scheme ->
        val host = System.getProperty("$scheme.proxyHost")?.trim().orEmpty()
        val port = System.getProperty("$scheme.proxyPort")?.trim()?.toIntOrNull() ?: -1
        if (host.isNotEmpty() && port in 1..65535) host to port else null
      } ?: return null
      val exclusions = System.getProperty("http.nonProxyHosts")
        ?.split('|')
        ?.mapNotNull { it.trim().takeIf(String::isNotEmpty) }
        .orEmpty()
      Triple(hostPort.first, hostPort.second, exclusions)
    } catch (_: Exception) {
      null
    }
  }

  @Command
  fun install(invoke: Invoke) {
    try {
      val options = invoke.parseArgs(InstallOptions::class.java)
      val updatesRoot = File(activity.cacheDir, "updates").canonicalFile
      val apk = File(options.path).canonicalFile
      val isDirectChild = apk.parentFile == updatesRoot
      if (!isDirectChild || !apk.isFile || !apk.name.endsWith(".apk", ignoreCase = true)) {
        invoke.reject("安装包路径无效，已拒绝启动系统安装器。")
        return
      }

      activity.runOnUiThread {
        try {
          if (activity.isFinishing || activity.isDestroyed) {
            invoke.reject("应用正在关闭，无法启动系统安装器。")
            return@runOnUiThread
          }
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
          ) {
            openUnknownSourcesSettings()
            invoke.reject("请允许 HOMURA 安装未知应用，然后返回并再次点“立即安装”。")
            return@runOnUiThread
          }

          val authority = activity.packageName + FILE_PROVIDER_SUFFIX
          val contentUri = FileProvider.getUriForFile(activity, authority, apk)
          val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, APK_MIME_TYPE)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          activity.startActivity(intent)
          invoke.resolve()
        } catch (error: ActivityNotFoundException) {
          invoke.reject("系统没有可用的 APK 安装器。")
        } catch (error: Exception) {
          invoke.reject(error.message ?: "无法启动系统安装器。")
        }
      }
    } catch (error: Exception) {
      invoke.reject(error.message ?: "无法读取安装包。")
    }
  }

  private fun openUnknownSourcesSettings() {
    try {
      val settingsIntent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:" + activity.packageName)
      ).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(settingsIntent)
    } catch (_: Exception) {
      try {
        activity.startActivity(
          Intent(Settings.ACTION_SECURITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
        )
      } catch (_: Exception) {
        // 部分定制 ROM 裁剪了安全设置入口，忽略跳转异常，由前端提示手动授权。
      }
    }
  }
}
