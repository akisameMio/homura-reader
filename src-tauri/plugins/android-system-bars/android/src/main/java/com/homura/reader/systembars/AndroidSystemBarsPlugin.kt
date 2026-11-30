package com.homura.reader.systembars

import android.app.Activity
import android.graphics.Rect
import android.os.Build
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class SystemBarsOptions {
  var dark: Boolean = false
}

@TauriPlugin
class AndroidSystemBarsPlugin(private val activity: Activity) : Plugin(activity) {
  private var attachedWebView: WebView? = null
  private var lastSafeBottomPx = 0

  override fun load(webView: WebView) {
    attachedWebView = webView
    // 禁用 WebView 双指捏合与内置缩放，避免整页缩放破坏移动端布局与悬浮底栏。
    webView.settings.setSupportZoom(false)
    webView.settings.builtInZoomControls = false
    webView.settings.displayZoomControls = false
    var lastVisibleHeight = 0
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val navBottom = safeBottomFromInsets(insets)
      if (navBottom != lastSafeBottomPx) {
        lastSafeBottomPx = navBottom
        pushSafeBottomInset(webView, navBottom)
      }
      val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val visibleHeight = if (imeBottom > 0) visibleHeightAboveIme(webView, imeBottom) else 0
      if (visibleHeight != lastVisibleHeight) {
        lastVisibleHeight = visibleHeight
        // 旧 WebView 不会把 IME 遮挡反映到 visualViewport，由抽屉按实际可见高度限位。
        webView.evaluateJavascript("""
          document.documentElement.style.setProperty('--homura-android-ime-viewport-height',
            $visibleHeight ? ($visibleHeight / window.devicePixelRatio) + 'px' : '');
          window.dispatchEvent(new Event('homura-android-ime-viewport'));
        """.trimIndent(), null)
      }
      ViewCompat.onApplyWindowInsets(view, insets)
    }
    ViewCompat.getRootWindowInsets(webView)?.let { insets ->
      lastSafeBottomPx = safeBottomFromInsets(insets)
      pushSafeBottomInset(webView, lastSafeBottomPx)
    }
    ViewCompat.requestApplyInsets(webView)
  }

  private fun safeBottomFromInsets(insets: WindowInsetsCompat): Int {
    return insets.getInsets(
      WindowInsetsCompat.Type.navigationBars() or WindowInsetsCompat.Type.displayCutout()
    ).bottom.coerceAtLeast(0)
  }

  private fun pushSafeBottomInset(webView: WebView, bottomPx: Int) {
    val clamped = bottomPx.coerceAtLeast(0)
    // 部分 Android WebView 在三大金刚键导航下不会把 navigationBars 写入 CSS env(safe-area-inset-bottom)，
    // 由原生 WindowInsets 同步真实底部安全区高度，避免悬浮底栏被导航栏遮挡。
    webView.evaluateJavascript("""
      document.documentElement.style.setProperty('--homura-android-safe-bottom',
        $clamped ? ($clamped / (window.devicePixelRatio || 1)) + 'px' : '0px');
    """.trimIndent(), null)
  }

  private fun visibleHeightAboveIme(webView: WebView, imeBottom: Int): Int {
    val keyboardTop = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      activity.windowManager.currentWindowMetrics.bounds.bottom - imeBottom
    } else {
      val frame = Rect()
      webView.getWindowVisibleDisplayFrame(frame)
      frame.bottom
    }
    val webViewPosition = IntArray(2)
    webView.getLocationOnScreen(webViewPosition)
    return (keyboardTop - webViewPosition[1]).coerceIn(0, webView.height)
  }

  @Command
  fun setAppearance(invoke: Invoke) {
    try {
      val options = invoke.parseArgs(SystemBarsOptions::class.java)
      activity.runOnUiThread {
        try {
          if (activity.isFinishing || activity.isDestroyed) {
            invoke.reject("Android activity unavailable")
            return@runOnUiThread
          }
          val window = activity.window
          if (window == null) {
            invoke.reject("Android window unavailable")
            return@runOnUiThread
          }
          // enableEdgeToEdge 已让系统栏透明，这里只负责切图标明暗，避免夜间深色底上压黑图标。
          val controller = WindowCompat.getInsetsController(window, window.decorView)
          controller.isAppearanceLightStatusBars = !options.dark
          controller.isAppearanceLightNavigationBars = !options.dark
          attachedWebView?.let { webView ->
            val currentBottom = ViewCompat.getRootWindowInsets(webView)
              ?.let(::safeBottomFromInsets)
              ?: lastSafeBottomPx
            lastSafeBottomPx = currentBottom
            pushSafeBottomInset(webView, currentBottom)
          }
          invoke.resolve()
        } catch (ex: Exception) {
          invoke.reject(ex.message ?: "Failed to update Android system bars")
        }
      }
    } catch (ex: Exception) {
      invoke.reject(ex.message ?: "Failed to update Android system bars")
    }
  }
}
