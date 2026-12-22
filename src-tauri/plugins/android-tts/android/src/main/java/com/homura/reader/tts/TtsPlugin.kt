package com.homura.reader.tts

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.Locale

@InvokeArg
class EventChannelOptions {
  lateinit var handler: Channel
}

@InvokeArg
class SpeakOptions {
  lateinit var utteranceId: String
  lateinit var text: String
  var voiceId: String? = null
  var rate: Double = 1.0
  var pitch: Double = 1.0
  var volume: Double = 1.0
}

@InvokeArg
class MetadataOptions {
  var title: String? = null
  var subtitle: String? = null
  var bookId: String? = null
}

@InvokeArg
class PlaybackStateOptions {
  lateinit var state: String
  var canPrev: Boolean = false
  var canNext: Boolean = false
}

private data class VoiceEntry(
  val id: String,
  val name: String,
  val lang: String,
  val local: Boolean,
)

@TauriPlugin
class TtsPlugin(private val activity: Activity) : Plugin(activity) {
  private val appContext = activity.applicationContext
  private val mainHandler = Handler(Looper.getMainLooper())
  private val initLock = Any()

  @Volatile
  private var channel: Channel? = null

  @Volatile
  private var tts: TextToSpeech? = null

  @Volatile
  private var ttsReady: Boolean = false

  @Volatile
  private var currentUtteranceId: String? = null

  @Volatile
  private var destroyed: Boolean = false

  private var initializing: Boolean = false
  private val pendingInitInvokes = mutableListOf<Invoke>()

  private val playbackListener = object : TtsPlaybackListener {
    override fun onMediaAction(action: String) {
      sendEvent(
        JSObject()
          .put("type", "media-action")
          .put("action", action),
      )
    }

    override fun onAudioNoisy() {
      sendEvent(JSObject().put("type", "audio-noisy"))
    }

    override fun onAudioFocus(focus: String) {
      sendEvent(
        JSObject()
          .put("type", "audio-focus")
          .put("focus", focus),
      )
    }
  }

  private val utteranceListener = object : UtteranceProgressListener() {
    override fun onStart(utteranceId: String?) {
      if (utteranceId == null || utteranceId != currentUtteranceId) return
      sendEvent(
        JSObject()
          .put("type", "start")
          .put("utteranceId", utteranceId),
      )
    }

    override fun onDone(utteranceId: String?) {
      if (utteranceId == null || utteranceId != currentUtteranceId) return
      currentUtteranceId = null
      sendEvent(
        JSObject()
          .put("type", "done")
          .put("utteranceId", utteranceId),
      )
    }

    @Deprecated("Deprecated in Java")
    override fun onError(utteranceId: String?) {
      emitUtteranceError(utteranceId, "TTS synthesis error")
    }

    override fun onError(utteranceId: String?, errorCode: Int) {
      emitUtteranceError(utteranceId, describeTtsError(errorCode))
    }

    override fun onStop(utteranceId: String?, interrupted: Boolean) {
      // QUEUE_FLUSH 抢占或 pause/stop 会触发 onStop，不转发为 done/error，避免误切下一句
      if (utteranceId != null && utteranceId == currentUtteranceId) {
        currentUtteranceId = null
      }
    }
  }

  override fun load(webView: WebView) {
    destroyed = false
    TtsPlaybackService.setListener(playbackListener)
  }

  override fun onDestroy(activity: AppCompatActivity) {
    destroyed = true
    channel = null
    currentUtteranceId = null
    TtsPlaybackService.setListener(null)
    TtsPlaybackService.stopPlayback(appContext)

    val pending = synchronized(initLock) {
      initializing = false
      val copy = pendingInitInvokes.toList()
      pendingInitInvokes.clear()
      copy
    }
    for (invoke in pending) {
      invoke.resolve(JSObject().put("ready", false))
    }

    val engine = tts
    tts = null
    ttsReady = false
    mainHandler.post {
      try {
        engine?.stop()
        engine?.shutdown()
      } catch (_: RuntimeException) {
        // 引擎已断开时忽略
      }
    }
    super.onDestroy(activity)
  }

  @Command
  fun setEventChannel(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(EventChannelOptions::class.java)
      channel = args.handler
      TtsPlaybackService.setListener(playbackListener)
      invoke.resolve()
    } catch (ex: Exception) {
      invoke.reject(ex.message ?: "Failed to set TTS event channel")
    }
  }

  @Command
  fun init(invoke: Invoke) {
    if (destroyed) {
      invoke.resolve(JSObject().put("ready", false))
      return
    }
    var shouldStart = false
    var readyEngine: String? = null
    val alreadyReady = synchronized(initLock) {
      val current = tts
      if (current != null && ttsReady) {
        readyEngine = safeDefaultEngine(current)
        true
      } else {
        pendingInitInvokes.add(invoke)
        if (!initializing) {
          initializing = true
          shouldStart = true
        }
        false
      }
    }

    if (alreadyReady) {
      invoke.resolve(buildInitResult(ready = true, engine = readyEngine))
      return
    }

    if (!shouldStart) return

    // TextToSpeech 服务绑定需在主线程创建，兼容部分 OEM 引擎对 Looper 的要求
    mainHandler.post {
      if (destroyed) {
        resolvePendingInit(ready = false, engine = null)
        return@post
      }
      var created: TextToSpeech? = null
      try {
        created = TextToSpeech(appContext) { status ->
          // 切回主线程处理，确保同步回调时 created 已完成赋值且状态读写一致
          mainHandler.post {
            val instance = created
            if (destroyed || instance == null) {
              try {
                instance?.shutdown()
              } catch (_: RuntimeException) {
              }
              resolvePendingInit(ready = false, engine = null)
              return@post
            }
            if (status == TextToSpeech.SUCCESS) {
              try {
                instance.setOnUtteranceProgressListener(utteranceListener)
              } catch (_: RuntimeException) {
              }
              val engineName = safeDefaultEngine(instance)
              synchronized(initLock) {
                if (destroyed) {
                  try {
                    instance.shutdown()
                  } catch (_: RuntimeException) {
                  }
                  return@synchronized
                }
                tts = instance
                ttsReady = true
              }
              if (destroyed) {
                resolvePendingInit(ready = false, engine = null)
              } else {
                resolvePendingInit(ready = true, engine = engineName)
              }
            } else {
              try {
                instance.shutdown()
              } catch (_: RuntimeException) {
              }
              synchronized(initLock) {
                if (tts === instance) {
                  tts = null
                }
                ttsReady = false
              }
              resolvePendingInit(ready = false, engine = null)
            }
          }
        }
      } catch (_: Exception) {
        try {
          created?.shutdown()
        } catch (_: RuntimeException) {
        }
        resolvePendingInit(ready = false, engine = null)
      }
    }
  }

  @Command
  fun listVoices(invoke: Invoke) {
    mainHandler.post {
      val engine = tts
      if (engine == null || !ttsReady) {
        invoke.resolve(JSObject().put("voices", JSArray()))
        return@post
      }
      val entries = try {
        engine.voices
          .orEmpty()
          .filterNotNull()
          .map { voice -> toVoiceEntry(voice) }
          .sortedWith(
            compareBy<VoiceEntry>(
              { it.lang.lowercase(Locale.ROOT) },
              { it.name.lowercase(Locale.ROOT) },
              { it.id },
            ),
          )
      } catch (_: Exception) {
        emptyList()
      }
      val list = JSArray()
      for (entry in entries) {
        list.put(
          JSObject()
            .put("id", entry.id)
            .put("name", entry.name)
            .put("lang", entry.lang)
            .put("local", entry.local),
        )
      }
      invoke.resolve(JSObject().put("voices", list))
    }
  }

  @Command
  fun speak(invoke: Invoke) {
    val args = try {
      invoke.parseArgs(SpeakOptions::class.java)
    } catch (ex: Exception) {
      invoke.reject(ex.message ?: "Invalid speak arguments")
      return
    }
    mainHandler.post {
      val engine = tts
      if (engine == null || !ttsReady) {
        invoke.reject("TTS engine is not ready")
        return@post
      }
      try {
        val voiceId = args.voiceId?.trim().orEmpty()
        if (voiceId.isNotEmpty()) {
          applyVoiceIfAvailable(engine, voiceId)
        }
        val safeRate = clampFinite(args.rate, 1.0, 0.5, 3.0)
        val safePitch = clampFinite(args.pitch, 1.0, 0.5, 2.0)
        val safeVolume = clampFinite(args.volume, 1.0, 0.0, 1.0)
        engine.setSpeechRate(safeRate)
        engine.setPitch(safePitch)

        val params = Bundle().apply {
          putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, safeVolume)
        }
        currentUtteranceId = args.utteranceId
        val result = engine.speak(args.text, TextToSpeech.QUEUE_FLUSH, params, args.utteranceId)
        if (result == TextToSpeech.ERROR) {
          if (currentUtteranceId == args.utteranceId) {
            currentUtteranceId = null
          }
          invoke.reject("TextToSpeech.speak failed")
          return@post
        }
        invoke.resolve()
      } catch (ex: Exception) {
        if (currentUtteranceId == args.utteranceId) {
          currentUtteranceId = null
        }
        invoke.reject(ex.message ?: "Failed to speak text")
      }
    }
  }

  @Command
  fun pause(invoke: Invoke) {
    mainHandler.post {
      currentUtteranceId = null
      try {
        tts?.stop()
      } catch (_: RuntimeException) {
      }
      TtsPlaybackService.pauseIfPlaying()
      invoke.resolve()
    }
  }

  @Command
  fun resume(invoke: Invoke) {
    mainHandler.post {
      val focused = TtsPlaybackService.requestAudioFocus(appContext)
      invoke.resolve(JSObject().put("focused", focused))
    }
  }

  @Command
  fun stop(invoke: Invoke) {
    mainHandler.post {
      currentUtteranceId = null
      try {
        tts?.stop()
      } catch (_: RuntimeException) {
      }
      TtsPlaybackService.stopPlayback(appContext)
      invoke.resolve()
    }
  }

  @Command
  fun updateMetadata(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(MetadataOptions::class.java)
      TtsPlaybackService.updateMetadata(
        appContext,
        args.title.orEmpty(),
        args.subtitle.orEmpty(),
        args.bookId.orEmpty(),
      )
      invoke.resolve()
    } catch (ex: Exception) {
      invoke.reject(ex.message ?: "Failed to update TTS metadata")
    }
  }

  @Command
  fun setPlaybackState(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(PlaybackStateOptions::class.java)
      val state = args.state
      if (state != TtsPlaybackService.STATE_PLAYING &&
        state != TtsPlaybackService.STATE_PAUSED &&
        state != TtsPlaybackService.STATE_STOPPED
      ) {
        invoke.reject("Invalid playback state: $state")
        return
      }
      TtsPlaybackService.setPlaybackState(appContext, state, args.canPrev, args.canNext)
      invoke.resolve()
    } catch (ex: Exception) {
      invoke.reject(ex.message ?: "Failed to set TTS playback state")
    }
  }

  private fun sendEvent(payload: JSObject) {
    channel?.send(payload)
  }

  private fun emitUtteranceError(utteranceId: String?, message: String) {
    if (utteranceId == null || utteranceId != currentUtteranceId) return
    currentUtteranceId = null
    sendEvent(
      JSObject()
        .put("type", "error")
        .put("utteranceId", utteranceId)
        .put("message", message),
    )
  }

  private fun resolvePendingInit(ready: Boolean, engine: String?) {
    val invokes = synchronized(initLock) {
      initializing = false
      val copy = pendingInitInvokes.toList()
      pendingInitInvokes.clear()
      copy
    }
    val payload = buildInitResult(ready, engine)
    for (pending in invokes) {
      pending.resolve(payload)
    }
  }

  private fun buildInitResult(ready: Boolean, engine: String?): JSObject {
    val obj = JSObject().put("ready", ready)
    if (!engine.isNullOrBlank()) {
      obj.put("engine", engine)
    }
    return obj
  }

  private fun safeDefaultEngine(engine: TextToSpeech): String? {
    return try {
      engine.defaultEngine
    } catch (_: RuntimeException) {
      null
    }
  }

  private fun applyVoiceIfAvailable(engine: TextToSpeech, voiceId: String) {
    val currentVoiceName = try {
      engine.voice?.name
    } catch (_: RuntimeException) {
      null
    }
    if (currentVoiceName == voiceId) return
    val target = try {
      engine.voices?.firstOrNull { it != null && it.name == voiceId }
    } catch (_: RuntimeException) {
      null
    } ?: return
    try {
      engine.voice = target
    } catch (_: RuntimeException) {
    }
  }

  private fun toVoiceEntry(voice: Voice): VoiceEntry {
    val langTag = try {
      voice.locale?.toLanguageTag().orEmpty()
    } catch (_: RuntimeException) {
      ""
    }
    val id = voice.name.orEmpty()
    return VoiceEntry(
      id = id,
      name = id,
      lang = langTag,
      local = !voice.isNetworkConnectionRequired,
    )
  }

  private fun clampFinite(value: Double, fallback: Double, min: Double, max: Double): Float {
    val safe = if (value.isFinite()) value else fallback
    return safe.toFloat().coerceIn(min.toFloat(), max.toFloat())
  }

  private fun describeTtsError(errorCode: Int): String {
    return when (errorCode) {
      TextToSpeech.ERROR_SYNTHESIS -> "TTS synthesis failed"
      TextToSpeech.ERROR_SERVICE -> "TTS service error"
      TextToSpeech.ERROR_OUTPUT -> "TTS audio output error"
      TextToSpeech.ERROR_NETWORK -> "TTS network error"
      TextToSpeech.ERROR_NETWORK_TIMEOUT -> "TTS network timeout"
      TextToSpeech.ERROR_INVALID_REQUEST -> "TTS invalid request"
      TextToSpeech.ERROR_NOT_INSTALLED_YET -> "TTS voice data not installed"
      else -> "TTS error ($errorCode)"
    }
  }
}
