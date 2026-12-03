package com.homura.reader.predictiveback

import android.app.Activity
import android.os.Build
import android.os.SystemClock
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager

private const val NATIVE_FALLBACK_DEDUP_MS = 150L

@InvokeArg
class EnableOptions {
  var handler: Channel? = null
  var releaseChannel: Boolean = false
}

@TauriPlugin
class PredictiveBackPlugin(initialActivity: Activity) : Plugin(initialActivity) {
  @Volatile
  private var currentActivity: Activity = initialActivity
  @Volatile
  private var channel: Channel? = null
  private var callback: Any? = null
  private var callbackActivity: Activity? = null
  private var fallbackBackCallback: OnBackPressedCallback? = null
  private var fallbackActivity: AppCompatActivity? = null
  private var enabled: Boolean = false
  private var lastNativeInvokedAtMs: Long = 0L

  // 同进程重建 Activity 时，Tauri 单例插件的构造参数仍指向旧实例；
  // 每次操作优先解析 PluginManager 当前存活的 Activity。
  private fun resolveActivity(): Activity {
    val managed = PluginManager.activity
    if (managed != null && !managed.isFinishing && !managed.isDestroyed) {
      currentActivity = managed
      return managed
    }
    return currentActivity
  }

  @Command
  fun supported(invoke: Invoke) {
    val supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
    invoke.resolve(JSObject().put("supported", supported))
  }

  @Command
  fun enable(invoke: Invoke) {
    val options = try {
      invoke.parseArgs(EnableOptions::class.java)
    } catch (ex: Exception) {
      invoke.reject(ex.message ?: "Failed to parse predictive back options")
      return
    }
    val nextHandler = options.handler
    val targetActivity = resolveActivity()
    targetActivity.runOnUiThread {
      try {
        val active = resolveActivity()
        if (active.isFinishing || active.isDestroyed) {
          invoke.reject("Activity is finishing")
          return@runOnUiThread
        }
        nextHandler?.let { channel = it }
        checkNotNull(channel) { "Predictive back channel is missing" }

        enabled = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
          registerCallback(active, refresh = true)
        }
        attachFallbackCallback(active)
        invoke.resolve()
      } catch (ex: Exception) {
        enabled = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
          unregisterCallback()
        }
        if (channel == null) {
          detachFallbackCallback()
        }
        invoke.reject(ex.message ?: "Failed to enable predictive back")
      }
    }
  }

  @Command
  fun disable(invoke: Invoke) {
    val options = try {
      invoke.parseArgs(EnableOptions::class.java)
    } catch (_: Exception) {
      EnableOptions()
    }
    val targetActivity = resolveActivity()
    targetActivity.runOnUiThread {
      try {
        val active = resolveActivity()
        if (options.releaseChannel) channel = null
        else options.handler?.let { channel = it }
        enabled = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
          unregisterCallback()
        }
        // 只要通道已建立，即使退出阅读器/设置二级页也保留常驻兜底回调，
        // 防止 Activity 重建后 AppPlugin 的旧回调失效导致主页返回直接退回桌面。
        if (channel != null && !active.isFinishing && !active.isDestroyed) {
          attachFallbackCallback(active)
        } else {
          detachFallbackCallback()
        }
        invoke.resolve()
      } catch (ex: Exception) {
        invoke.reject(ex.message ?: "Failed to disable predictive back")
      }
    }
  }

  @Command
  fun moveToBackground(invoke: Invoke) {
    val targetActivity = resolveActivity()
    targetActivity.runOnUiThread {
      try {
        val active = resolveActivity()
        if (active.isFinishing || active.isDestroyed) {
          invoke.reject("Activity is finishing")
          return@runOnUiThread
        }
        val moved = active.moveTaskToBack(true)
        invoke.resolve(JSObject().put("moved", moved))
      } catch (ex: Exception) {
        invoke.reject(ex.message ?: "Failed to move task to background")
      }
    }
  }

  @android.annotation.TargetApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun registerCallback(targetActivity: Activity, refresh: Boolean = false) {
    if (callback != null) {
      if (!refresh && callbackActivity === targetActivity) return
      unregisterCallback()
    }
    callback = PredictiveBackRegistration.register(targetActivity) { phase, progress, swipeEdge, touchX, touchY, frameTimeMillis ->
      if (phase == "invoked") {
        lastNativeInvokedAtMs = SystemClock.uptimeMillis()
      }
      dispatch(phase, progress, swipeEdge, touchX, touchY, frameTimeMillis)
    }
    callbackActivity = targetActivity
  }

  @android.annotation.TargetApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun unregisterCallback() {
    val current = callback ?: return
    val host = callbackActivity ?: currentActivity
    PredictiveBackRegistration.unregister(host, current)
    callback = null
    callbackActivity = null
  }

  // 部分 Android 14/15/16 ROM 在三键返回或跳过 OnBackAnimationCallback 时会落到
  // OnBackPressedDispatcher；同时在 Activity 重建后 Tauri AppPlugin 的旧回调会失效。
  // 只要通道已建立就在当前活跃 Activity 栈顶保持一层兜底，避免返回直接穿透回桌面。
  private fun attachFallbackCallback(targetActivity: Activity) {
    val appCompat = targetActivity as? AppCompatActivity ?: return
    if (appCompat.isFinishing || appCompat.isDestroyed) return
    detachFallbackCallback()
    val fallback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (channel == null) {
          isEnabled = false
          appCompat.onBackPressedDispatcher.onBackPressed()
          return
        }
        val now = SystemClock.uptimeMillis()
        if (now - lastNativeInvokedAtMs < NATIVE_FALLBACK_DEDUP_MS) {
          return
        }
        dispatch("invoked", Float.NaN, -1, Float.NaN, Float.NaN, now)
      }
    }
    appCompat.onBackPressedDispatcher.addCallback(fallback)
    fallbackBackCallback = fallback
    fallbackActivity = appCompat
  }

  private fun detachFallbackCallback() {
    fallbackBackCallback?.remove()
    fallbackBackCallback = null
    fallbackActivity = null
  }

  override fun onRestart(activity: AppCompatActivity) {
    super.onRestart(activity)
    currentActivity = activity
  }

  override fun onResume(activity: AppCompatActivity) {
    super.onResume(activity)
    currentActivity = activity
    if (channel != null) {
      // AndroidX 会在 onStart/onResume 重排返回回调，这里在当前活跃 Activity 上重新置顶。
      attachFallbackCallback(activity)
      if (enabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        try {
          registerCallback(activity, refresh = true)
        } catch (ex: Exception) {
          android.util.Log.w("PredictiveBackPlugin", "Failed to restore predictive back callback", ex)
        }
      }
    }
  }

  override fun onDestroy(activity: AppCompatActivity) {
    if (callbackActivity === activity && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      unregisterCallback()
    }
    if (fallbackActivity === activity) {
      detachFallbackCallback()
    }
    // 仅当销毁的正是当前活跃 Activity 时才清空状态，避免旧 Activity 延迟销毁冲掉新实例。
    if (currentActivity === activity) {
      enabled = false
      channel = null
    }
    super.onDestroy(activity)
  }

  private fun dispatch(
    phase: String,
    progress: Float = Float.NaN,
    swipeEdge: Int = -1,
    touchX: Float = Float.NaN,
    touchY: Float = Float.NaN,
    frameTimeMillis: Long = 0
  ) {
    val payload = JSObject().apply {
      put("phase", phase)
      put("frameTimeMillis", frameTimeMillis)
      if (!progress.isNaN()) {
        put("progress", progress.toDouble())
        put("swipeEdge", swipeEdge)
        put("touchX", touchX.toDouble())
        put("touchY", touchY.toDouble())
      }
    }
    channel?.send(payload)
  }
}
