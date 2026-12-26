package app.pingup.notify

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/** Foreground service that keeps the mic / camera alive while Vaanio is in the background (Android 14+), and
 *  JavaScript timers running with the screen off, so a call can reconnect. Its state is only used on the main thread. */
class PingUpCallService : Service() {
  private var task: Pair<HeadlessJsTaskContext, Int>? = null
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    pending = false
    running = this
    // always shown first, even when the call is already over: Android closes the app otherwise
    val shown = show()
    if (!shown || !wanted) finish() else keepTimersRunning()
    return START_NOT_STICKY
  }

  /** Shows or updates the notification. */
  private fun show(): Boolean {
    val n = build(title, video, muted)
    val t = types(video)
    return try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, n, t or phoneCall())
      true
    } catch (e: Exception) {
      // phoneCall refused (an OEM quirk): the mic / camera types alone, as before Telecom
      try {
        if (phoneCall() == 0) throw e
        ServiceCompat.startForeground(this, NOTIFICATION_ID, n, t)
        true
      } catch (_: Exception) {
        // not allowed right now (e.g. started from the background): the call still works while visible
        false
      }
    }
  }

  /** Telecom's own type for an ongoing call (MANAGE_OWN_CALLS, a normal permission); Android 10+. */
  private fun phoneCall(): Int =
    if (Build.VERSION.SDK_INT >= 30 && granted(Manifest.permission.MANAGE_OWN_CALLS)) ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL else 0

  /** React Native stops timers while the app isn't visible, unless a headless task runs. */
  private fun keepTimersRunning() {
    if (task != null) return
    try {
      val react = (application as? ReactApplication)?.reactHost?.currentReactContext ?: return
      val tasks = HeadlessJsTaskContext.getInstance(react)
      task = Pair(tasks, tasks.startTask(HeadlessJsTaskConfig(TASK, Arguments.createMap(), 0, true)))
      wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PingUp:call")
        .apply { setReferenceCounted(false); acquire(MAX_AWAKE_MS) }
    } catch (e: Exception) {
      // the call goes on; it just can't reconnect with the screen off
    }
  }

  private fun release() {
    try {
      task?.let { it.first.finishTask(it.second) }
    } catch (e: Exception) {
      // JavaScript was restarted meanwhile: its tasks are gone already
    }
    try {
      wakeLock?.let { if (it.isHeld) it.release() }
    } catch (e: Exception) {
      // it ran out at the same moment
    }
    task = null
    wakeLock = null
  }

  private fun finish() {
    if (running === this) running = null
    release()
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    if (running === this) running = null
    release()
    super.onDestroy()
  }

  /** The app was swiped away from recents: the call is over on this phone. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    wanted = false
    stopScreenShare()
    if (!pending) finish()
    super.onTaskRemoved(rootIntent)
  }

  /** Sharing has its own service, which would keep the screen shared (modules/pingup-pip, ScreenShareStop). */
  private fun stopScreenShare() {
    try {
      Class.forName("app.pingup.pip.ScreenShareStop").getMethod("now", Context::class.java).invoke(null, applicationContext)
    } catch (_: Throwable) {
      // a build without that module can't share the screen
    }
  }

  private fun granted(permission: String) =
    ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

  private fun types(video: Boolean): Int {
    if (Build.VERSION.SDK_INT < 30) return 0
    var t = 0
    if (granted(Manifest.permission.RECORD_AUDIO)) t = t or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    if (video && granted(Manifest.permission.CAMERA)) t = t or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
    return t
  }

  private fun build(title: String, video: Boolean, muted: Boolean): Notification {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
      // low importance: no sound or pop-up, just the ongoing row (the call itself is already audible)
      nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.pingup_call_channel_ongoing), NotificationManager.IMPORTANCE_LOW).apply {
        setShowBadge(false)
      })
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
      ?: Intent().setPackage(packageName)
    val pi = PendingIntent.getActivity(this, 7301, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val icon = resources.getIdentifier("notification_icon", "drawable", packageName).takeIf { it != 0 } ?: applicationInfo.icon
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(icon)
      .setColor(0xFF8B1E3F.toInt())
      .setContentTitle(title)
      .setContentText(getString(if (video) R.string.pingup_call_ongoing_video else R.string.pingup_call_ongoing_voice))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setOngoing(true)
      .setUsesChronometer(true)
      .setContentIntent(pi)
      .addAction(R.drawable.pingup_ic_mic, getString(if (muted) R.string.pingup_call_unmute else R.string.pingup_call_mute),
        action(if (muted) OngoingCallReceiver.ACTION_UNMUTE else OngoingCallReceiver.ACTION_MUTE, 7302))
      .addAction(R.drawable.pingup_ic_call_end, getString(R.string.pingup_call_hang_up), action(OngoingCallReceiver.ACTION_HANGUP, 7303))
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  /** a tap on a notification button, for OngoingCallReceiver only */
  private fun action(name: String, code: Int): PendingIntent =
    PendingIntent.getBroadcast(this, code, Intent(this, OngoingCallReceiver::class.java).setAction(name), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  companion object {
    private const val CHANNEL = Notifier.ONGOING_CHANNEL
    private const val NOTIFICATION_ID = 7301
    /** registered in src/lib/rtc/callTask.ts */
    private const val TASK = "PingUpCall"
    /** a safety limit: the phone may sleep again even if a call never ends properly */
    private const val MAX_AWAKE_MS = 6 * 60 * 60_000L

    private val main = Handler(Looper.getMainLooper())
    private var running: PingUpCallService? = null
    /** Android was asked to start the service and hasn't yet: stopping it now would close the app */
    private var pending = false
    private var wanted = false
    private var title = "Vaanio call"
    private var video = false
    private var muted = false

    /** Starts the service, or updates the one that runs. */
    fun start(context: Context, callTitle: String, isVideo: Boolean, isMuted: Boolean = false) {
      val ctx = context.applicationContext
      main.post {
        title = callTitle
        video = isVideo
        muted = isMuted
        val live = running
        if (live != null) {
          wanted = true
          live.show()
          return@post
        }
        // no microphone permission → no media to protect (and startForeground would throw on Android 14+)
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return@post
        wanted = true
        if (pending) return@post
        pending = true
        try {
          ContextCompat.startForegroundService(ctx, Intent(ctx, PingUpCallService::class.java))
        } catch (e: Exception) {
          // background start not allowed: nothing to do, the call keeps running while the app is open
          pending = false
        }
      }
    }

    /** The Mute button's state, shown at once on the running notification. */
    fun setMuted(on: Boolean) {
      main.post {
        if (muted == on) return@post
        muted = on
        running?.show()
      }
    }

    /** A service that is still starting stops itself as soon as its notification is up. */
    fun stop() {
      main.post {
        wanted = false
        if (!pending) running?.finish()
      }
    }
  }
}
