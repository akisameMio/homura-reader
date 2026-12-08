package com.homura.reader.systembars

import android.app.Activity
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.PixelCopy
import android.view.View
import android.view.ViewTreeObserver
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.roundToInt

@InvokeArg
class SystemBarsOptions {
  var dark: Boolean = false
  var backgroundColor: String? = null
  var startupBackgroundColor: String? = null
  var startupPureBlack: Boolean = false
}

@InvokeArg
class SnapshotOptions {
  var x: Double = 0.0
  var y: Double = 0.0
  var width: Double = 0.0
  var height: Double = 0.0
  var dpr: Double = 0.0
  var maxDimension: Int = 1440
}

@TauriPlugin
class AndroidSystemBarsPlugin(private val activity: Activity) : Plugin(activity) {
  private val appearancePreferences by lazy { activity.getSharedPreferences("homura_appearance", Activity.MODE_PRIVATE) }
  private var attachedWebView: WebView? = null
  private var appliedBackgroundColor: Int? = null
  private var lastSafeInsets: Insets? = null
  private var lastVisibleHeight = 0
  private var imeAnimating = false
  private var resumed = false
  private var redrawGeneration = 0L
  private var redrawPending = false
  private val redrawFrame = Runnable { prepareRedraw() }
  private val windowFocusListener = ViewTreeObserver.OnWindowFocusChangeListener { focused ->
    if (focused) scheduleRedraw() else cancelRedraw()
  }
  private val attachListener = object : View.OnAttachStateChangeListener {
    override fun onViewAttachedToWindow(view: View) {
      ViewCompat.requestApplyInsets(view)
      scheduleRedraw()
    }

    override fun onViewDetachedFromWindow(view: View) {
      cancelRedraw()
    }
  }
  private val snapshotExecutor = ThreadPoolExecutor(0, 1, 10L, TimeUnit.SECONDS, LinkedBlockingQueue())
  private val snapshotInFlight = AtomicBoolean(false)

  private fun pushImeVisibleHeight(webView: WebView, visibleHeight: Int) {
    if (visibleHeight == lastVisibleHeight) return
    lastVisibleHeight = visibleHeight
    // 旧 WebView 不会把 IME 遮挡反映到 visualViewport，由抽屉按实际可见高度限位。
    webView.evaluateJavascript("""
      document.documentElement.style.setProperty('--homura-android-ime-viewport-height',
        $visibleHeight ? ($visibleHeight / window.devicePixelRatio) + 'px' : '');
      window.dispatchEvent(new Event('homura-android-ime-viewport'));
    """.trimIndent(), null)
  }

  override fun load(webView: WebView) {
    attachedWebView = webView
    resumed = resumed ||
      (activity as? AppCompatActivity)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
    val background = startupBackgroundColor()
    applyAppearance(ColorUtils.calculateLuminance(background) < 0.5, background)
    webView.viewTreeObserver.addOnWindowFocusChangeListener(windowFocusListener)
    webView.addOnAttachStateChangeListener(attachListener)
    // 禁用 WebView 双指捏合与内置缩放，避免整页缩放破坏移动端布局与悬浮底栏。
    webView.settings.setSupportZoom(false)
    webView.settings.builtInZoomControls = false
    webView.settings.displayZoomControls = false
    lastVisibleHeight = 0
    imeAnimating = false
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      updateSafeInsets(webView, insets)
      if (!imeAnimating) {
        val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val visibleHeight = if (imeBottom > 0) visibleHeightAboveIme(webView, imeBottom) else 0
        pushImeVisibleHeight(webView, visibleHeight)
      }
      ViewCompat.onApplyWindowInsets(view, insets)
    }
    // 跟随系统软键盘动画逐帧同步可见高度，让底部面板与输入法平滑联动而非瞬间跳变。
    ViewCompat.setWindowInsetsAnimationCallback(
      webView,
      object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        override fun onPrepare(animation: WindowInsetsAnimationCompat) {
          if ((animation.typeMask and WindowInsetsCompat.Type.ime()) != 0) {
            imeAnimating = true
          }
        }

        override fun onProgress(
          insets: WindowInsetsCompat,
          runningAnimations: MutableList<WindowInsetsAnimationCompat>
        ): WindowInsetsCompat {
          if (runningAnimations.any { (it.typeMask and WindowInsetsCompat.Type.ime()) != 0 }) {
            val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            val visibleHeight = if (imeBottom > 0) visibleHeightAboveIme(webView, imeBottom) else 0
            pushImeVisibleHeight(webView, visibleHeight)
          }
          return insets
        }

        override fun onEnd(animation: WindowInsetsAnimationCompat) {
          if ((animation.typeMask and WindowInsetsCompat.Type.ime()) != 0) {
            imeAnimating = false
            ViewCompat.getRootWindowInsets(webView)?.let { insets ->
              val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
              val visibleHeight = if (imeBottom > 0) visibleHeightAboveIme(webView, imeBottom) else 0
              pushImeVisibleHeight(webView, visibleHeight)
            }
          }
        }
      }
    )
    ViewCompat.requestApplyInsets(webView)
    scheduleRedraw()
  }

  override fun onResume(activity: AppCompatActivity) {
    if (activity !== this.activity) return
    resumed = true
    scheduleRedraw()
  }

  override fun onPause(activity: AppCompatActivity) {
    if (activity !== this.activity) return
    resumed = false
    cancelRedraw()
  }

  override fun onDestroy(activity: AppCompatActivity) {
    if (activity !== this.activity) return
    resumed = false
    cancelRedraw()
    attachedWebView?.let { webView ->
      webView.viewTreeObserver.removeOnWindowFocusChangeListener(windowFocusListener)
      webView.removeOnAttachStateChangeListener(attachListener)
      ViewCompat.setOnApplyWindowInsetsListener(webView, null)
      ViewCompat.setWindowInsetsAnimationCallback(webView, null)
    }
    attachedWebView = null
  }

  private fun canRedraw(webView: WebView): Boolean {
    return resumed && webView.isAttachedToWindow && webView.isShown &&
      webView.windowVisibility == View.VISIBLE && webView.hasWindowFocus()
  }

  private fun scheduleRedraw() {
    val webView = attachedWebView ?: return
    if (redrawPending || !canRedraw(webView)) return
    redrawPending = true
    webView.postOnAnimation(redrawFrame)
  }

  private fun cancelRedraw() {
    attachedWebView?.removeCallbacks(redrawFrame)
    redrawPending = false
    redrawGeneration++
  }

  private fun prepareRedraw() {
    val webView = attachedWebView ?: return
    if (!canRedraw(webView)) {
      redrawPending = false
      return
    }
    ViewCompat.requestApplyInsets(webView)
    // 等 WebView 提交可绘制状态，再合并到下一帧，避免恢复时先画旧瓦片。
    webView.postVisualStateCallback(++redrawGeneration, object : WebView.VisualStateCallback() {
      override fun onComplete(requestId: Long) {
        if (requestId != redrawGeneration) return
        redrawPending = false
        if (canRedraw(webView)) webView.postInvalidateOnAnimation()
      }
    })
  }

  private fun safeInsetsFrom(insets: WindowInsetsCompat): Insets {
    return insets.getInsetsIgnoringVisibility(
      WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    )
  }

  private fun updateSafeInsets(webView: WebView, insets: WindowInsetsCompat) {
    val previous = lastSafeInsets
    val next = safeInsetsFrom(insets)
    if (next.top == previous?.top && next.bottom == previous.bottom) return
    if (next.top == 0 && next.bottom == 0 && previous != null) {
      val root = ViewCompat.getRootWindowInsets(webView) ?: return
      val barsVisible = root.isVisible(WindowInsetsCompat.Type.statusBars()) ||
        root.isVisible(WindowInsetsCompat.Type.navigationBars())
      val rootInsets = safeInsetsFrom(root)
      if (!canRedraw(webView) || !barsVisible || rootInsets.top != 0 || rootInsets.bottom != 0) return
    }
    lastSafeInsets = next
    pushSafeInsets(webView, next)
  }

  private fun pushSafeInsets(webView: WebView, insets: Insets) {
    // 部分 WebView 不会把系统栏遮挡写入 CSS env()，由原生同步实际的上下安全区。
    webView.evaluateJavascript("""
      (() => {
        const style = document.documentElement?.style;
        if (!style) return;
        const dpr = window.devicePixelRatio || 1;
        const top = (${insets.top} / dpr) + 'px';
        const bottom = (${insets.bottom} / dpr) + 'px';
        if (style.getPropertyValue('--homura-android-safe-top') !== top) {
          style.setProperty('--homura-android-safe-top', top);
        }
        if (style.getPropertyValue('--homura-android-safe-bottom') !== bottom) {
          style.setProperty('--homura-android-safe-bottom', bottom);
        }
      })();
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

  private fun startupBackgroundColor(): Int {
    val saved = appearancePreferences.getInt("startup_background", 0)
    if (saved != 0) return saved
    val night = (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    return if (night && appearancePreferences.getBoolean("startup_pure_black", false)) {
      Color.BLACK
    } else {
      activity.getColor(R.color.homura_window_canvas)
    }
  }

  private fun applyAppearance(dark: Boolean, color: Int?) {
    val window = activity.window
    if (color != null && color != appliedBackgroundColor) {
      // 通过 Window 更新 DecorView 的底色，保留透明系统栏和 WebView 的硬件合成。
      window.setBackgroundDrawable(ColorDrawable(color))
      attachedWebView?.setBackgroundColor(color)
      appliedBackgroundColor = color
    }
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !dark
    controller.isAppearanceLightNavigationBars = !dark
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
          val color = options.backgroundColor?.let(Color::parseColor)
          if (color != null) {
            val startup = options.startupBackgroundColor?.let(Color::parseColor) ?: 0
            if (appearancePreferences.getInt("startup_background", 0) != startup ||
              appearancePreferences.getBoolean("startup_pure_black", false) != options.startupPureBlack) {
              appearancePreferences.edit()
                .putInt("startup_background", startup)
                .putBoolean("startup_pure_black", options.startupPureBlack)
                .apply()
            }
          }
          applyAppearance(options.dark, color)
          attachedWebView?.let { webView -> lastSafeInsets?.let { pushSafeInsets(webView, it) } }
          invoke.resolve()
        } catch (ex: Exception) {
          invoke.reject(ex.message ?: "Failed to update Android system bars")
        }
      }
    } catch (ex: Exception) {
      invoke.reject(ex.message ?: "Failed to update Android system bars")
    }
  }

  @Command
  fun captureSnapshot(invoke: Invoke) {
    if (!snapshotInFlight.compareAndSet(false, true)) {
      invoke.reject("Android WebView snapshot already in progress")
      return
    }
    try {
      val options = invoke.parseArgs(SnapshotOptions::class.java)
      activity.runOnUiThread {
        try {
          if (activity.isFinishing || activity.isDestroyed) {
            rejectSnapshot(invoke, "Android activity unavailable")
            return@runOnUiThread
          }
          val window = activity.window
          val webView = attachedWebView
          if (window == null || webView == null || webView.width <= 0 || webView.height <= 0) {
            rejectSnapshot(invoke, "Android WebView unavailable")
            return@runOnUiThread
          }

          val loc = IntArray(2)
          webView.getLocationInWindow(loc)
          val winLeft = loc[0]
          val winTop = loc[1]
          val scale = if (options.dpr > 0.0 && options.dpr.isFinite()) {
            options.dpr.coerceIn(0.25, 8.0)
          } else {
            webView.resources.displayMetrics.density.toDouble().coerceAtLeast(1.0)
          }

          if (
            !options.x.isFinite() || !options.y.isFinite() ||
            !options.width.isFinite() || !options.height.isFinite() ||
            options.width <= 0.0 || options.height <= 0.0
          ) {
            rejectSnapshot(invoke, "Invalid Android WebView snapshot bounds")
            return@runOnUiThread
          }
          fun pixel(value: Double, limit: Int) = (value * scale).coerceIn(0.0, limit.toDouble()).roundToInt()
          val srcRect = Rect(
            winLeft + pixel(options.x, webView.width),
            winTop + pixel(options.y, webView.height),
            winLeft + pixel(options.x + options.width, webView.width),
            winTop + pixel(options.y + options.height, webView.height)
          )
          val srcW = srcRect.width()
          val srcH = srcRect.height()
          if (srcW < 4 || srcH < 4) {
            rejectSnapshot(invoke, "Empty Android WebView snapshot bounds")
            return@runOnUiThread
          }

          val maxDim = options.maxDimension.coerceIn(256, 2048)
          val longest = max(srcW, srcH)
          val (outW, outH) = if (longest <= maxDim) {
            srcW to srcH
          } else {
            val ratio = maxDim.toDouble() / longest.toDouble()
            (srcW * ratio).roundToInt().coerceAtLeast(1) to (srcH * ratio).roundToInt().coerceAtLeast(1)
          }

          val bitmap = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
              PixelCopy.request(window, srcRect, bitmap, { result ->
                if (result == PixelCopy.SUCCESS) encodeSnapshotBitmap(bitmap, invoke)
                else drawWebViewFallback(webView, srcRect, winLeft, winTop, bitmap, invoke)
              }, Handler(Looper.getMainLooper()))
            } catch (ex: IllegalArgumentException) {
              drawWebViewFallback(webView, srcRect, winLeft, winTop, bitmap, invoke)
            }
          } else {
            drawWebViewFallback(webView, srcRect, winLeft, winTop, bitmap, invoke)
          }
        } catch (ex: Exception) {
          rejectSnapshot(invoke, ex.message ?: "Failed to capture Android WebView snapshot")
        }
      }
    } catch (ex: Exception) {
      rejectSnapshot(invoke, ex.message ?: "Failed to capture Android WebView snapshot")
    }
  }

  private fun drawWebViewFallback(
    webView: WebView,
    srcRect: Rect,
    winLeft: Int,
    winTop: Int,
    bitmap: Bitmap,
    invoke: Invoke
  ) {
    try {
      val canvas = Canvas(bitmap)
      canvas.scale(
        bitmap.width.toFloat() / srcRect.width().toFloat(),
        bitmap.height.toFloat() / srcRect.height().toFloat()
      )
      canvas.translate(-(srcRect.left - winLeft).toFloat(), -(srcRect.top - winTop).toFloat())
      webView.draw(canvas)
      encodeSnapshotBitmap(bitmap, invoke)
    } catch (ex: Exception) {
      if (!bitmap.isRecycled) bitmap.recycle()
      rejectSnapshot(invoke, ex.message ?: "Failed to draw Android WebView snapshot")
    }
  }

  private fun rejectSnapshot(invoke: Invoke, message: String) {
    snapshotInFlight.set(false)
    invoke.reject(message)
  }

  private fun encodeSnapshotBitmap(bitmap: Bitmap, invoke: Invoke) {
    snapshotExecutor.execute {
      try {
        val out = ByteArrayOutputStream()
        if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 94, out)) {
          throw IllegalStateException("Failed to compress snapshot")
        }
        invoke.resolve(JSObject().apply {
          put("jpegBase64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
        })
      } catch (ex: Exception) {
        invoke.reject(ex.message ?: "Failed to encode Android WebView snapshot")
      } finally {
        if (!bitmap.isRecycled) bitmap.recycle()
        snapshotInFlight.set(false)
      }
    }
  }
}
