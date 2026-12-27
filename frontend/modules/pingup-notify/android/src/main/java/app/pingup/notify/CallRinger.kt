package app.pingup.notify

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.database.ContentObserver
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** What an incoming call does on this phone right now: the ringtone and / or vibration. */
internal class RingPlan(val sound: Uri?, val vibration: LongArray?) {
  val rings get() = sound != null || vibration != null

  companion object {
    private val DEFAULT_VIBRATION = longArrayOf(0, 1_000, 1_000)

    /** (sound, vibrate). The ringer switch and Do Not Disturb win; then the call channel's own choices. */
    fun decide(ringerMode: Int, dnd: Boolean, blocked: Boolean, hasSound: Boolean, vibrates: Boolean): Pair<Boolean, Boolean> = when {
      blocked || dnd -> false to false
      ringerMode == AudioManager.RINGER_MODE_SILENT -> false to false
      // like Android's own notifications: vibrate mode always vibrates
      ringerMode == AudioManager.RINGER_MODE_VIBRATE -> false to true
      else -> hasSound to vibrates
    }

    /** DND silences this call: alarms-only / total silence always; priority-only unless it lets the caller in.
     *  Same rules as src/lib/ringRulesCore.ts dndBlocks. */
    fun dndBlocks(filter: Int, priorityAllows: Boolean): Boolean = when (filter) {
      NotificationManager.INTERRUPTION_FILTER_ALARMS, NotificationManager.INTERRUPTION_FILTER_NONE -> true
      NotificationManager.INTERRUPTION_FILTER_PRIORITY -> !priorityAllows
      else -> false
    }

    /** Priority-only DND lets this caller ring: a saved contact's tel: uri it allows, or calls from anyone. */
    fun priorityAllows(nm: NotificationManager?, caller: Uri?): Boolean {
      if (nm == null) return false
      // needs READ_CONTACTS (or listener access); without it: the policy below
      try { if (Build.VERSION.SDK_INT >= 33 && caller != null && nm.matchesCallFilter(caller)) return true } catch (_: Exception) {}
      return try {
        val p = nm.notificationPolicy
        (p.priorityCategories and NotificationManager.Policy.PRIORITY_CATEGORY_CALLS) != 0 && p.priorityCallSenders == NotificationManager.Policy.PRIORITY_SENDERS_ANY
      } catch (_: Exception) {
        false
      }
    }

    /** From the call channel (the user may have changed its sound in the phone's settings) and the ringer mode.
     *  inApp: the open app rings (its own screen), even with call notifications turned off. */
    fun of(ctx: Context, channelId: String, caller: Uri? = null, inApp: Boolean = false): RingPlan {
      var sound: Uri? = Settings.System.DEFAULT_RINGTONE_URI
      var vibration: LongArray? = DEFAULT_VIBRATION
      var blocked = !inApp && !NotificationManagerCompat.from(ctx).areNotificationsEnabled()
      val nm = ctx.getSystemService(NotificationManager::class.java)
      val ch = if (Build.VERSION.SDK_INT >= 26) nm?.getNotificationChannel(channelId) else null
      if (ch != null && Build.VERSION.SDK_INT >= 26) {
        if (ch.importance == NotificationManager.IMPORTANCE_NONE && !inApp) blocked = true
        sound = ch.sound
        vibration = if (ch.shouldVibrate()) ch.vibrationPattern?.takeIf { it.size >= 2 } ?: DEFAULT_VIBRATION else null
      } else {
        // no channels (Android 7) or not made yet: the app's saved call settings
        val specs = Notifier.settings(ctx).optJSONArray("channels")
        if (specs != null) for (i in 0 until specs.length()) {
          val c = specs.optJSONObject(i) ?: continue
          if (c.optString("base") != "call") continue
          sound = when (val s = c.optString("sound", "default")) { "none" -> null; "default" -> Settings.System.DEFAULT_RINGTONE_URI; else -> Uri.parse(s) }
          val v = c.optJSONArray("vibration")
          vibration = if (v == null || v.length() < 2) null else LongArray(v.length()) { v.optLong(it) }
        }
      }
      val filter = nm?.currentInterruptionFilter ?: NotificationManager.INTERRUPTION_FILTER_ALL
      val dnd = filter != NotificationManager.INTERRUPTION_FILTER_ALL &&
        dndBlocks(filter, filter == NotificationManager.INTERRUPTION_FILTER_PRIORITY && priorityAllows(nm, caller))
      val mode = (ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.ringerMode ?: AudioManager.RINGER_MODE_NORMAL
      val (s, v) = decide(mode, dnd, blocked, sound != null, vibration != null)
      return RingPlan(if (s) sound else null, if (v) vibration ?: DEFAULT_VIBRATION else null)
    }
  }
}

/** The ringtone (USAGE_NOTIFICATION_RINGTONE, looping), vibration and transient audio focus. Any thread. */
internal object Bell {
  private val ATTRS: AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
    .build()
  private var player: MediaPlayer? = null
  private var vibrator: Vibrator? = null
  private var focus: AudioFocusRequest? = null
  private var am: AudioManager? = null
  private val noFocus = AudioManager.OnAudioFocusChangeListener { }

  @Volatile var playing = false
    private set

  /** false: nothing could play (no sound, no vibrator, or the player failed). */
  @Synchronized
  fun start(ctx: Context, plan: RingPlan): Boolean {
    stop()
    val app = ctx.applicationContext
    var ok = false
    plan.sound?.let { uri ->
      // a tone that can't be read any more (deleted, moved): the phone's default ringtone
      if (play(app, uri) || (uri != Settings.System.DEFAULT_RINGTONE_URI && play(app, Settings.System.DEFAULT_RINGTONE_URI))) {
        takeFocus(app)
        ok = true
      }
    }
    plan.vibration?.let { if (vibrate(app, it)) ok = true }
    playing = ok
    // a volume key quiets the ring (screen off or Vaanio in the background too)
    if (ok) VolumeWatch.watch(app) { CallRinger.silence() }
    return ok
  }

  @Synchronized
  fun stop() {
    playing = false
    VolumeWatch.unwatch()
    player?.let { p -> try { p.stop() } catch (_: Exception) {}; try { p.release() } catch (_: Exception) {} }
    player = null
    try { vibrator?.cancel() } catch (_: Exception) {}
    vibrator = null
    try {
      val a = am
      if (a != null) {
        val r = focus
        if (Build.VERSION.SDK_INT >= 26 && r != null) a.abandonAudioFocusRequest(r)
        else @Suppress("DEPRECATION") a.abandonAudioFocus(noFocus)
      }
    } catch (_: Exception) {}
    focus = null
    am = null
  }

  private fun play(ctx: Context, uri: Uri): Boolean {
    player = loop(ctx, uri)
    return player != null
  }

  /** A ringtone looping on every Android version (Ringtone.isLooping is 28+). null: it can't be played. */
  fun loop(ctx: Context, uri: Uri): MediaPlayer? {
    val p = MediaPlayer()
    return try {
      p.setAudioAttributes(ATTRS)
      p.setDataSource(ctx, uri)
      p.isLooping = true
      p.prepare()
      p.start()
      p
    } catch (_: Exception) {
      try { p.release() } catch (_: Exception) {}
      null
    }
  }

  private fun vibrate(ctx: Context, pattern: LongArray): Boolean = try {
    val v = if (Build.VERSION.SDK_INT >= 31) ctx.getSystemService(VibratorManager::class.java)?.defaultVibrator
    else @Suppress("DEPRECATION") (ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)
    if (v == null || !v.hasVibrator()) false else {
      when {
        Build.VERSION.SDK_INT >= 33 -> v.vibrate(VibrationEffect.createWaveform(pattern, 0), VibrationAttributes.createForUsage(VibrationAttributes.USAGE_RINGTONE))
        Build.VERSION.SDK_INT >= 26 -> @Suppress("DEPRECATION") v.vibrate(VibrationEffect.createWaveform(pattern, 0), ATTRS)
        else -> @Suppress("DEPRECATION") v.vibrate(pattern, 0, ATTRS)
      }
      vibrator = v
      true
    }
  } catch (_: Exception) {
    false
  }

  private fun takeFocus(ctx: Context) {
    try {
      val a = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
      if (Build.VERSION.SDK_INT >= 26) {
        val r = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(ATTRS).setOnAudioFocusChangeListener(noFocus).build()
        a.requestAudioFocus(r)
        focus = r
      } else {
        @Suppress("DEPRECATION") a.requestAudioFocus(noFocus, AudioManager.STREAM_RING, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      }
      am = a
    } catch (_: Exception) {
      // rings without focus
    }
  }
}

/** How long a call rings: the app's limit cut to the server's deadline (push `ru`). Same as ringRulesCore.ts. */
internal object RingTime {
  /** the backend's CALL_RING_TIMEOUT_SECONDS default */
  const val DEFAULT_MS = 30_000L

  /** 0: the deadline passed (never ring). */
  fun window(ringMs: Long, ringUntil: Long?, now: Long): Long {
    val base = if (ringMs > 0) ringMs else DEFAULT_MS
    if (ringUntil == null || ringUntil <= 0) return base
    val left = ringUntil - now
    return if (left <= 0) 0 else minOf(base, left)
  }

  /** The deadline on this phone's clock, from the server's send time (sa): a wrong phone clock can't stop the ring. */
  fun local(ringUntil: Long?, sentAt: Long?, now: Long): Long? =
    if (ringUntil == null || sentAt == null || sentAt <= 0) ringUntil else now + (ringUntil - sentAt)
}

/** Volume key pressed while ringing: the ring goes quiet, like WhatsApp (seen as a ring-volume change). */
internal object VolumeWatch {
  private var observer: ContentObserver? = null
  private var app: Context? = null
  private var onPress: (() -> Unit)? = null

  @Synchronized
  fun watch(ctx: Context, onPress: () -> Unit) {
    unwatch()
    val c = ctx.applicationContext
    val am = c.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    val start = try { am.getStreamVolume(AudioManager.STREAM_RING) } catch (_: Exception) { return }
    val o = object : ContentObserver(Handler(Looper.getMainLooper())) {
      override fun onChange(selfChange: Boolean) {
        val now = try { am.getStreamVolume(AudioManager.STREAM_RING) } catch (_: Exception) { return }
        if (now != start) fire(this)
      }
    }
    try {
      c.contentResolver.registerContentObserver(Settings.System.CONTENT_URI, true, o)
      observer = o
      app = c
      this.onPress = onPress
    } catch (_: Exception) {
      // no volume-key silencing on this phone
    }
  }

  @Synchronized
  fun unwatch() {
    observer?.let { o -> try { app?.contentResolver?.unregisterContentObserver(o) } catch (_: Exception) {} }
    observer = null
    onPress = null
  }

  private fun fire(o: ContentObserver) {
    val f = synchronized(this) { if (observer !== o) null else onPress.also { unwatch() } }
    f?.invoke()
  }
}

/** Rings an incoming call from a short foreground service (type phoneCall), like WhatsApp: works on a locked phone
 *  and with Vaanio swiped away, where MIUI and others mute or block the channel's own sound. */
class CallRinger : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    pending = false
    // always foreground first, even when the ring is already over: Android closes the app otherwise
    if (!foreground(notification ?: placeholder())) {
      running = null
      // Android 8–13 kill the app when a started foreground service never calls startForeground: a plain one, then stop
      try { startForeground(Notifier.CALL_ID, placeholder()) } catch (_: Exception) {}
      try { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) } catch (_: Exception) {}
      stopSelf()
      // not allowed after all: ring without the service, best-effort
      main.post { if (wanted) plan?.let { p -> ringingId?.let { if (mayRing(it)) Bell.start(applicationContext, p) } } }
      return START_NOT_STICKY
    }
    running = this
    if (!wanted) finish()
    else plan?.let { p -> ringingId?.let { if (mayRing(it)) Bell.start(applicationContext, p) } }
    return START_NOT_STICKY
  }

  internal fun foreground(n: Notification): Boolean = try {
    // typed start from Android 10 (API 29); plain startForeground below
    val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL else 0
    ServiceCompat.startForeground(this, Notifier.CALL_ID, n, type)
    true
  } catch (_: Exception) {
    false
  }

  /** Never shown in practice: the call notification is handed over before the service starts. */
  private fun placeholder(): Notification =
    NotificationCompat.Builder(this, quietChannel(this) ?: Notifier.ONGOING_CHANNEL)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(getString(R.string.pingup_call_channel_incoming))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .build()

  internal fun finish() {
    if (running === this) running = null
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    if (running === this) running = null
    super.onDestroy()
  }

  companion object {
    /** the ringing call's notification while this service rings: nothing to hear from the channel itself */
    const val QUIET_CHANNEL = "pingup_ring"

    private val main = Handler(Looper.getMainLooper())
    private var running: CallRinger? = null
    @Volatile private var pending = false
    @Volatile private var wanted = false
    @Volatile private var notification: Notification? = null
    @Volatile private var plan: RingPlan? = null
    @Volatile private var ringingId: String? = null
    private var app: Context? = null
    private val timeout = Runnable { ringingId?.let { id -> app?.let { Notifier.cancelCall(it, id) } } }

    @Volatile private var appRingsOn = false
    /** The open app rings (in-app incoming screen): the native ring waits, never both at once. Only while its
     *  JavaScript lives: a swiped-away app never leaves later calls quiet. */
    val appRings: Boolean get() = appRingsOn && CallEvents.jsAlive
    /** the call a volume key silenced: it keeps ringing on screen, without sound or vibration */
    @Volatile private var silencedId: String? = null
    @Volatile private var appCallId: String? = null

    private fun mayRing(callId: String) = !appRings && silencedId != callId

    /** High importance (heads-up + full-screen screen), no sound or vibration. null: the user turned it off. */
    fun quietChannel(ctx: Context): String? {
      if (Build.VERSION.SDK_INT < 26) return QUIET_CHANNEL
      val nm = ctx.getSystemService(NotificationManager::class.java) ?: return null
      val ch = nm.getNotificationChannel(QUIET_CHANNEL)
      if (ch != null) return if (ch.importance == NotificationManager.IMPORTANCE_NONE) null else QUIET_CHANNEL
      try {
        nm.createNotificationChannel(NotificationChannel(QUIET_CHANNEL, ctx.getString(R.string.pingup_call_channel_ringing), NotificationManager.IMPORTANCE_HIGH).apply {
          setSound(null, null)
          enableVibration(false)
          setShowBadge(false)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
      } catch (_: Exception) {
        return null
      }
      return QUIET_CHANNEL
    }

    /** phoneCall needs MANAGE_OWN_CALLS (normal permission); Android 14+ also FOREGROUND_SERVICE_PHONE_CALL. */
    private fun allowed(ctx: Context): Boolean {
      fun has(p: String) = ContextCompat.checkSelfPermission(ctx, p) == PackageManager.PERMISSION_GRANTED
      if (Build.VERSION.SDK_INT >= 30 && !has(Manifest.permission.MANAGE_OWN_CALLS)) return false
      if (Build.VERSION.SDK_INT >= 34 && !has(Manifest.permission.FOREGROUND_SERVICE_PHONE_CALL)) return false
      return true
    }

    private fun remember(ctx: Context, callId: String, p: RingPlan, timeoutMs: Long) {
      app = ctx.applicationContext
      plan = p
      ringingId = callId
      main.removeCallbacks(timeout)
      main.postDelayed(timeout, timeoutMs)
    }

    /** true: the service rings this call; `n` (on the quiet channel) becomes its notification. A high-priority
     *  FCM message lets an app start a foreground service from the background. */
    internal fun start(ctx: Context, callId: String, n: Notification, p: RingPlan, timeoutMs: Long): Boolean {
      val c = ctx.applicationContext
      if (!allowed(c)) return false
      notification = n
      wanted = true
      remember(c, callId, p, timeoutMs)
      val live = running
      if (live != null) {
        main.post { if (wanted && ringingId == callId && live.foreground(n) && mayRing(callId)) Bell.start(c, p) }
        return true
      }
      return try {
        pending = true
        ContextCompat.startForegroundService(c, Intent(c, CallRinger::class.java))
        true
      } catch (_: Exception) {
        // e.g. ForegroundServiceStartNotAllowedException: the caller rings another way
        pending = false
        wanted = false
        notification = null
        false
      }
    }

    /** Without the service (it couldn't start): the ringtone straight from here, best-effort. */
    internal fun ringDirect(ctx: Context, callId: String, p: RingPlan, timeoutMs: Long): Boolean {
      remember(ctx, callId, p, timeoutMs)
      wanted = true
      if (!mayRing(callId) || Bell.start(ctx, p)) return true
      wanted = false
      return false
    }

    /** The open app rings this call itself: remembered, so leaving the app hands the ring over (resume). */
    internal fun hold(ctx: Context, callId: String, p: RingPlan, timeoutMs: Long) {
      remember(ctx, callId, p, timeoutMs)
      wanted = true
    }

    /** Answered, declined, hung up or timed out (null = whichever call): silence now, notification gone. */
    fun stop(callId: String?) {
      if (callId != null && ringingId != null && callId != ringingId) return
      wanted = false
      ringingId = null
      plan = null
      notification = null
      Bell.stop()
      main.removeCallbacks(timeout)
      main.post { if (!wanted && !pending) running?.finish() }
    }

    /** From the module: the in-app ringtone started (the native ring stops) or stopped (and with it the Bell
     *  it played on). */
    fun appRinging(on: Boolean) {
      val was = appRingsOn
      appRingsOn = on
      if (!on) appCallId = null
      if (on || was) Bell.stop()
    }

    /** The open app rings this call: the call channel's sound and vibration under the same rules (looping). */
    internal fun ringInApp(ctx: Context, callId: String, p: RingPlan) {
      appRinging(true)
      appCallId = callId
      if (silencedId != callId) Bell.start(ctx, p)
    }

    /** A volume key during the ring: quiet now, still ringing on screen (Answer / Decline stay). */
    fun silence() {
      silencedId = (if (appRingsOn) appCallId else null) ?: ringingId ?: appCallId
      Bell.stop()
    }

    /** The same call shown again (e.g. Vaanio went to the background while ringing): ring if paused. */
    fun resume(callId: String) {
      val c = app ?: return
      val p = plan ?: return
      if (wanted && ringingId == callId && mayRing(callId) && !Bell.playing) Bell.start(c, p)
    }
  }
}
