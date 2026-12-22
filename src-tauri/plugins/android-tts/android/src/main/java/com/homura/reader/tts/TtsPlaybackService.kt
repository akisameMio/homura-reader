package com.homura.reader.tts

import android.Manifest
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.content.ContextCompat

internal interface TtsPlaybackListener {
  fun onMediaAction(action: String)
  fun onAudioNoisy()
  fun onAudioFocus(focus: String)
}

internal data class TtsMetadata(
  val title: String = "",
  val subtitle: String = "",
  val bookId: String = "",
)

internal data class TtsPlaybackSnapshot(
  val state: String = TtsPlaybackService.STATE_STOPPED,
  val canPrev: Boolean = false,
  val canNext: Boolean = false,
)

/**
 * 负责后台 TTS 与 HTTP 听书的前台保活、通知栏媒体控制、MediaSession 线控与音频焦点管理。
 * 只持有 applicationContext，通过 companion 回调与 TtsPlugin 通信，避免泄漏 Activity。
 */
class TtsPlaybackService : Service() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var mediaSession: MediaSession? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var noisyRegistered: Boolean = false
  @Volatile private var isForeground: Boolean = false

  private val noisyReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
        emitAudioNoisy()
      }
    }
  }

  private val mediaSessionCallback = object : MediaSession.Callback() {
    override fun onPlay() {
      emitMediaAction("play")
    }

    override fun onPause() {
      emitMediaAction("pause")
    }

    override fun onSkipToNext() {
      emitMediaAction("next")
    }

    override fun onSkipToPrevious() {
      emitMediaAction("prev")
    }

    override fun onStop() {
      emitMediaAction("stop")
    }

    override fun onMediaButtonEvent(mediaButtonIntent: Intent): Boolean {
      return super.onMediaButtonEvent(mediaButtonIntent)
    }
  }

  override fun onCreate() {
    super.onCreate()
    activeService = this
    ensureNotificationChannel(this)
    initMediaSession()
    initWakeLock()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val startedAsForeground = intent?.getBooleanExtra(EXTRA_STARTED_AS_FOREGROUND, false) == true
    when (intent?.action) {
      ACTION_PREV -> {
        emitMediaAction("prev")
        return START_NOT_STICKY
      }
      ACTION_NEXT -> {
        emitMediaAction("next")
        return START_NOT_STICKY
      }
      ACTION_PLAY -> {
        emitMediaAction("play")
        return START_NOT_STICKY
      }
      ACTION_PAUSE -> {
        emitMediaAction("pause")
        return START_NOT_STICKY
      }
      ACTION_TOGGLE -> {
        emitMediaAction("toggle")
        return START_NOT_STICKY
      }
      ACTION_STOP, ACTION_DISMISS -> {
        emitMediaAction("stop")
        if (startedAsForeground && !isForeground) {
          promoteToForeground(buildNotification(playbackSnapshot, metadataSnapshot))
        }
        stopPlaybackAndSelf()
        return START_NOT_STICKY
      }
      ACTION_SYNC_STATE -> {
        // Android 8+ 调用 startForegroundService 后，即使状态在送达前已切为 paused/stopped，
        // 也必须先补一次 startForeground 再退回或停止，避免 ForegroundServiceDidNotStartInTimeException。
        if (startedAsForeground && !isForeground && playbackSnapshot.state != STATE_PLAYING) {
          promoteToForeground(buildNotification(playbackSnapshot, metadataSnapshot))
        }
        applyPlaybackStateOnMain()
        return START_NOT_STICKY
      }
      else -> {
        if (startedAsForeground && !isForeground && playbackSnapshot.state != STATE_PLAYING) {
          promoteToForeground(buildNotification(playbackSnapshot, metadataSnapshot))
        }
        applyPlaybackStateOnMain()
        return START_NOT_STICKY
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onTaskRemoved(rootIntent: Intent?) {
    if (playbackSnapshot.state != STATE_PLAYING) {
      stopPlaybackAndSelf()
    }
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    unregisterNoisyReceiver()
    abandonAudioFocusInternal()
    releaseWakeLock()
    releaseMediaSession()
    isForeground = false
    if (activeService === this) {
      activeService = null
    }
    super.onDestroy()
  }

  private fun initMediaSession() {
    val session = MediaSession(this, MEDIA_SESSION_TAG)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      @Suppress("DEPRECATION")
      session.setFlags(
        MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or
          MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS,
      )
    }
    session.setCallback(mediaSessionCallback, mainHandler)
    mediaSession = session
    updateMediaMetadataInternal(metadataSnapshot)
  }

  private fun releaseMediaSession() {
    val session = mediaSession ?: return
    mediaSession = null
    try {
      session.isActive = false
      session.setCallback(null)
      session.release()
    } catch (ex: RuntimeException) {
      Log.w(TAG, "Failed to release MediaSession: ${ex.message}")
    }
  }

  private fun initWakeLock() {
    val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
    wakeLock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKELOCK_TAG).apply {
      setReferenceCounted(false)
    }
  }

  private fun acquireWakeLock() {
    try {
      val lock = wakeLock ?: return
      if (!lock.isHeld) {
        lock.acquire(WAKELOCK_TIMEOUT_MS)
      }
    } catch (ex: RuntimeException) {
      Log.w(TAG, "Failed to acquire WakeLock: ${ex.message}")
    }
  }

  private fun releaseWakeLock() {
    try {
      val lock = wakeLock ?: return
      if (lock.isHeld) {
        lock.release()
      }
    } catch (ex: RuntimeException) {
      Log.w(TAG, "Failed to release WakeLock: ${ex.message}")
    }
  }

  private fun registerNoisyReceiver() {
    if (noisyRegistered) return
    val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        @Suppress("DEPRECATION")
        registerReceiver(noisyReceiver, filter)
      }
      noisyRegistered = true
    } catch (ex: RuntimeException) {
      Log.w(TAG, "Failed to register ACTION_AUDIO_BECOMING_NOISY receiver: ${ex.message}")
    }
  }

  private fun unregisterNoisyReceiver() {
    if (!noisyRegistered) return
    noisyRegistered = false
    try {
      unregisterReceiver(noisyReceiver)
    } catch (_: IllegalArgumentException) {
      // 接收器已注销时忽略
    }
  }

  private fun applyPlaybackStateOnMain() {
    val snapshot = playbackSnapshot
    when (snapshot.state) {
      STATE_PLAYING -> {
        requestAudioFocusInternal(applicationContext)
        registerNoisyReceiver()
        acquireWakeLock()
        updateMediaMetadataInternal(metadataSnapshot)
        updateMediaPlaybackStateInternal(snapshot)
        mediaSession?.isActive = true
        promoteToForeground(buildNotification(snapshot, metadataSnapshot))
      }
      STATE_PAUSED -> {
        unregisterNoisyReceiver()
        releaseWakeLock()
        updateMediaMetadataInternal(metadataSnapshot)
        updateMediaPlaybackStateInternal(snapshot)
        mediaSession?.isActive = true
        detachForegroundAndNotify(buildNotification(snapshot, metadataSnapshot))
      }
      else -> {
        stopPlaybackAndSelf()
      }
    }
  }

  private fun refreshMetadataAndNotificationOnMain() {
    val snapshot = playbackSnapshot
    val meta = metadataSnapshot
    updateMediaMetadataInternal(meta)
    if (snapshot.state == STATE_STOPPED) return
    val notification = buildNotification(snapshot, meta)
    if (snapshot.state == STATE_PLAYING && !isForeground) {
      promoteToForeground(notification)
    } else {
      postNotificationIfAllowed(notification)
    }
  }

  private fun stopPlaybackAndSelf() {
    playbackSnapshot = playbackSnapshot.copy(state = STATE_STOPPED)
    unregisterNoisyReceiver()
    abandonAudioFocusInternal()
    releaseWakeLock()
    updateMediaPlaybackStateInternal(playbackSnapshot)
    mediaSession?.isActive = false
    if (isForeground) {
      try {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } catch (ex: RuntimeException) {
        Log.w(TAG, "Failed to stopForeground: ${ex.message}")
      }
      isForeground = false
    }
    cancelNotification()
    stopSelf()
  }

  private fun promoteToForeground(notification: Notification) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      isForeground = true
    } catch (ex: RuntimeException) {
      isForeground = false
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        ex is ForegroundServiceStartNotAllowedException
      ) {
        Log.w(TAG, "Foreground service start not allowed: ${ex.message}")
      } else if (ex is SecurityException) {
        Log.w(TAG, "SecurityException starting foreground service: ${ex.message}")
      } else {
        Log.w(TAG, "Failed to start foreground service: ${ex.message}")
      }
      // 前台启动受限时仍尝试刷新普通通知，避免影响朗读本身
      postNotificationIfAllowed(notification)
    }
  }

  private fun detachForegroundAndNotify(notification: Notification) {
    if (isForeground) {
      try {
        stopForeground(STOP_FOREGROUND_DETACH)
      } catch (ex: RuntimeException) {
        Log.w(TAG, "Failed to detach foreground service: ${ex.message}")
      }
      isForeground = false
    }
    postNotificationIfAllowed(notification)
  }

  private fun canPostNotifications(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
    return ContextCompat.checkSelfPermission(
      this,
      Manifest.permission.POST_NOTIFICATIONS,
    ) == PackageManager.PERMISSION_GRANTED
  }

  private fun postNotificationIfAllowed(notification: Notification) {
    if (!canPostNotifications()) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    try {
      manager.notify(NOTIFICATION_ID, notification)
    } catch (ex: SecurityException) {
      Log.w(TAG, "Notification permission denied when posting update: ${ex.message}")
    } catch (ex: RuntimeException) {
      Log.w(TAG, "Failed to post notification: ${ex.message}")
    }
  }

  private fun cancelNotification() {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    try {
      manager.cancel(NOTIFICATION_ID)
    } catch (ex: RuntimeException) {
      Log.w(TAG, "Failed to cancel notification: ${ex.message}")
    }
  }

  private fun updateMediaMetadataInternal(meta: TtsMetadata) {
    val session = mediaSession ?: return
    val displayTitle = meta.title.ifBlank { DEFAULT_TITLE }
    val builder = MediaMetadata.Builder()
      .putString(MediaMetadata.METADATA_KEY_TITLE, displayTitle)
      .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, displayTitle)
      .putString(MediaMetadata.METADATA_KEY_ARTIST, meta.subtitle)
      .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, meta.subtitle)
    if (meta.bookId.isNotBlank()) {
      builder.putString(MediaMetadata.METADATA_KEY_MEDIA_ID, meta.bookId)
    }
    session.setMetadata(builder.build())
  }

  private fun updateMediaPlaybackStateInternal(snapshot: TtsPlaybackSnapshot) {
    val session = mediaSession ?: return
    val nativeState = when (snapshot.state) {
      STATE_PLAYING -> PlaybackState.STATE_PLAYING
      STATE_PAUSED -> PlaybackState.STATE_PAUSED
      else -> PlaybackState.STATE_STOPPED
    }
    var actions = PlaybackState.ACTION_PLAY or
      PlaybackState.ACTION_PAUSE or
      PlaybackState.ACTION_PLAY_PAUSE or
      PlaybackState.ACTION_STOP
    if (snapshot.canPrev) {
      actions = actions or PlaybackState.ACTION_SKIP_TO_PREVIOUS
    }
    if (snapshot.canNext) {
      actions = actions or PlaybackState.ACTION_SKIP_TO_NEXT
    }
    val playbackSpeed = if (snapshot.state == STATE_PLAYING) 1.0f else 0.0f
    val state = PlaybackState.Builder()
      .setActions(actions)
      .setState(nativeState, PlaybackState.PLAYBACK_POSITION_UNKNOWN, playbackSpeed)
      .build()
    session.setPlaybackState(state)
  }

  private fun buildNotification(
    snapshot: TtsPlaybackSnapshot,
    meta: TtsMetadata,
  ): Notification {
    val isPlaying = snapshot.state == STATE_PLAYING
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }

    val title = meta.title.ifBlank { DEFAULT_TITLE }
    builder
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(title)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setOnlyAlertOnce(true)
      .setOngoing(isPlaying)
      .setShowWhen(false)
      .setDeleteIntent(serviceActionPendingIntent(ACTION_DISMISS, REQUEST_CODE_DISMISS))

    if (meta.subtitle.isNotBlank()) {
      builder.setContentText(meta.subtitle)
    }

    launchAppPendingIntent()?.let { builder.setContentIntent(it) }

    val compactIndices = mutableListOf<Int>()
    var actionIndex = 0

    if (snapshot.canPrev) {
      builder.addAction(
        Notification.Action.Builder(
          Icon.createWithResource(this, android.R.drawable.ic_media_previous),
          "Previous",
          serviceActionPendingIntent(ACTION_PREV, REQUEST_CODE_PREV),
        ).build(),
      )
      compactIndices.add(actionIndex++)
    }

    val toggleAction = if (isPlaying) ACTION_PAUSE else ACTION_PLAY
    val toggleIcon = if (isPlaying) {
      android.R.drawable.ic_media_pause
    } else {
      android.R.drawable.ic_media_play
    }
    val toggleLabel = if (isPlaying) "Pause" else "Play"
    builder.addAction(
      Notification.Action.Builder(
        Icon.createWithResource(this, toggleIcon),
        toggleLabel,
        serviceActionPendingIntent(toggleAction, REQUEST_CODE_TOGGLE),
      ).build(),
    )
    compactIndices.add(actionIndex++)

    if (snapshot.canNext) {
      builder.addAction(
        Notification.Action.Builder(
          Icon.createWithResource(this, android.R.drawable.ic_media_next),
          "Next",
          serviceActionPendingIntent(ACTION_NEXT, REQUEST_CODE_NEXT),
        ).build(),
      )
      compactIndices.add(actionIndex++)
    }

    builder.addAction(
      Notification.Action.Builder(
        Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel),
        "Stop",
        serviceActionPendingIntent(ACTION_STOP, REQUEST_CODE_STOP),
      ).build(),
    )
    if (compactIndices.size < 3) {
      compactIndices.add(actionIndex)
    }

    val style = Notification.MediaStyle()
      .setShowActionsInCompactView(*compactIndices.toIntArray())
    mediaSession?.sessionToken?.let { style.setMediaSession(it) }
    builder.setStyle(style)

    return builder.build()
  }

  private fun launchAppPendingIntent(): PendingIntent? {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    return PendingIntent.getActivity(
      this,
      REQUEST_CODE_CONTENT,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun serviceActionPendingIntent(action: String, requestCode: Int): PendingIntent {
    val intent = Intent(this, TtsPlaybackService::class.java).setAction(action)
    return PendingIntent.getService(
      this,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  companion object {
    private const val TAG = "TtsPlaybackService"
    private const val CHANNEL_ID = "homura_tts_playback"
    private const val CHANNEL_NAME = "TTS Playback"
    private const val MEDIA_SESSION_TAG = "HOMURA_TTS"
    private const val WAKELOCK_TAG = "homura:tts_playback"
    private const val WAKELOCK_TIMEOUT_MS = 2L * 60 * 60 * 1000
    private const val NOTIFICATION_ID = 41021
    private const val DEFAULT_TITLE = "HOMURA"

    const val STATE_PLAYING = "playing"
    const val STATE_PAUSED = "paused"
    const val STATE_STOPPED = "stopped"

    private const val ACTION_SYNC_STATE = "com.homura.reader.tts.ACTION_SYNC_STATE"
    private const val ACTION_PREV = "com.homura.reader.tts.ACTION_PREV"
    private const val ACTION_NEXT = "com.homura.reader.tts.ACTION_NEXT"
    private const val ACTION_PLAY = "com.homura.reader.tts.ACTION_PLAY"
    private const val ACTION_PAUSE = "com.homura.reader.tts.ACTION_PAUSE"
    private const val ACTION_TOGGLE = "com.homura.reader.tts.ACTION_TOGGLE"
    private const val ACTION_STOP = "com.homura.reader.tts.ACTION_STOP"
    private const val ACTION_DISMISS = "com.homura.reader.tts.ACTION_DISMISS"
    private const val EXTRA_STARTED_AS_FOREGROUND = "com.homura.reader.tts.EXTRA_STARTED_AS_FOREGROUND"

    private const val REQUEST_CODE_CONTENT = 100
    private const val REQUEST_CODE_PREV = 101
    private const val REQUEST_CODE_TOGGLE = 102
    private const val REQUEST_CODE_NEXT = 103
    private const val REQUEST_CODE_STOP = 104
    private const val REQUEST_CODE_DISMISS = 105

    private val sharedMainHandler = Handler(Looper.getMainLooper())
    private val audioAttributes: AudioAttributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
      .build()

    @Volatile
    private var activeService: TtsPlaybackService? = null

    @Volatile
    private var listener: TtsPlaybackListener? = null

    @Volatile
    private var metadataSnapshot: TtsMetadata = TtsMetadata()

    @Volatile
    private var playbackSnapshot: TtsPlaybackSnapshot = TtsPlaybackSnapshot()

    @Volatile
    private var audioManagerRef: AudioManager? = null

    private var audioFocusRequest: AudioFocusRequest? = null

    private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
      val focusEvent = when (focusChange) {
        AudioManager.AUDIOFOCUS_LOSS -> "loss"
        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> "loss-transient"
        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> "loss-duck"
        AudioManager.AUDIOFOCUS_GAIN -> "gain"
        else -> null
      }
      if (focusEvent != null) {
        emitAudioFocus(focusEvent)
      }
    }

    internal fun setListener(next: TtsPlaybackListener?) {
      listener = next
    }

    private fun emitMediaAction(action: String) {
      listener?.onMediaAction(action)
    }

    private fun emitAudioNoisy() {
      listener?.onAudioNoisy()
    }

    private fun emitAudioFocus(focus: String) {
      listener?.onAudioFocus(focus)
    }

    private fun ensureNotificationChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
      val channel = NotificationChannel(
        CHANNEL_ID,
        CHANNEL_NAME,
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        setShowBadge(false)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setSound(null, null)
        enableVibration(false)
      }
      manager.createNotificationChannel(channel)
    }

    internal fun requestAudioFocus(context: Context): Boolean {
      return requestAudioFocusInternal(context.applicationContext)
    }

    private fun requestAudioFocusInternal(appContext: Context): Boolean {
      val manager = (appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)
        ?: return false
      audioManagerRef = manager
      return try {
        val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          val request = audioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(audioAttributes)
            .setAcceptsDelayedFocusGain(true)
            .setWillPauseWhenDucked(false)
            .setOnAudioFocusChangeListener(audioFocusChangeListener, sharedMainHandler)
            .build()
            .also { audioFocusRequest = it }
          manager.requestAudioFocus(request)
        } else {
          @Suppress("DEPRECATION")
          manager.requestAudioFocus(
            audioFocusChangeListener,
            AudioManager.STREAM_MUSIC,
            AudioManager.AUDIOFOCUS_GAIN,
          )
        }
        result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
      } catch (ex: RuntimeException) {
        Log.w(TAG, "Failed to request audio focus: ${ex.message}")
        false
      }
    }

    private fun abandonAudioFocusInternal() {
      val manager = audioManagerRef ?: return
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          audioFocusRequest?.let { manager.abandonAudioFocusRequest(it) }
          audioFocusRequest = null
        } else {
          @Suppress("DEPRECATION")
          manager.abandonAudioFocus(audioFocusChangeListener)
        }
      } catch (ex: RuntimeException) {
        Log.w(TAG, "Failed to abandon audio focus: ${ex.message}")
      }
    }

    internal fun updateMetadata(
      context: Context,
      title: String,
      subtitle: String,
      bookId: String,
    ) {
      metadataSnapshot = TtsMetadata(title = title, subtitle = subtitle, bookId = bookId)
      val service = activeService ?: return
      sharedMainHandler.post {
        service.refreshMetadataAndNotificationOnMain()
      }
    }

    internal fun setPlaybackState(
      context: Context,
      state: String,
      canPrev: Boolean,
      canNext: Boolean,
    ) {
      val appContext = context.applicationContext
      playbackSnapshot = TtsPlaybackSnapshot(state = state, canPrev = canPrev, canNext = canNext)
      when (state) {
        STATE_PLAYING -> {
          val service = activeService
          if (service != null) {
            sharedMainHandler.post {
              service.applyPlaybackStateOnMain()
            }
            if (!service.isForeground) {
              startForegroundCompat(appContext)
            }
          } else {
            startForegroundCompat(appContext)
          }
        }
        STATE_PAUSED -> {
          val service = activeService ?: return
          sharedMainHandler.post {
            service.applyPlaybackStateOnMain()
          }
        }
        else -> {
          stopPlayback(appContext)
        }
      }
    }

    internal fun pauseIfPlaying() {
      val snapshot = playbackSnapshot
      if (snapshot.state != STATE_PLAYING) return
      playbackSnapshot = snapshot.copy(state = STATE_PAUSED)
      val service = activeService ?: return
      sharedMainHandler.post {
        service.applyPlaybackStateOnMain()
      }
    }

    internal fun stopPlayback(context: Context) {
      playbackSnapshot = playbackSnapshot.copy(state = STATE_STOPPED)
      val service = activeService
      if (service != null) {
        sharedMainHandler.post {
          service.stopPlaybackAndSelf()
        }
        return
      }
      abandonAudioFocusInternal()
      try {
        context.applicationContext.stopService(
          Intent(context.applicationContext, TtsPlaybackService::class.java),
        )
      } catch (_: RuntimeException) {
        // 服务未运行时忽略
      }
    }

    private fun startForegroundCompat(appContext: Context) {
      val intent = Intent(appContext, TtsPlaybackService::class.java)
        .setAction(ACTION_SYNC_STATE)
        .putExtra(EXTRA_STARTED_AS_FOREGROUND, true)
      try {
        ContextCompat.startForegroundService(appContext, intent)
      } catch (ex: RuntimeException) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
          ex is ForegroundServiceStartNotAllowedException
        ) {
          Log.w(TAG, "Cannot start TTS foreground service from background: ${ex.message}")
        } else {
          Log.w(TAG, "Failed to start TTS foreground service: ${ex.message}")
        }
        // 启动失败时仍确保音频焦点申请一次，避免静默失去焦点控制
        requestAudioFocusInternal(appContext)
      }
    }
  }
}
