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
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** Foreground service that keeps the mic / camera alive while PingUp is in the background (Android 14+).
 *  Camera is added only when its permission is granted: startForeground throws otherwise. */
class PingUpCallService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "PingUp call"
    val video = intent?.getBooleanExtra(EXTRA_VIDEO, false) ?: false
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, build(title, video), types(video))
    } catch (e: Exception) {
      // not allowed right now (e.g. started from the background): the call still works while visible
      stopSelf()
    }
    return START_NOT_STICKY
  }

  /** The app was swiped away from recents: the call is over on this phone. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    stopSelf()
    super.onTaskRemoved(rootIntent)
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

  private fun build(title: String, video: Boolean): Notification {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
      // low importance: no sound or pop-up, just the ongoing row (the call itself is already audible)
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "Ongoing calls", NotificationManager.IMPORTANCE_LOW).apply {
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
      .setContentText(if (video) "Ongoing video call · tap to return" else "Ongoing voice call · tap to return")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setOngoing(true)
      .setUsesChronometer(true)
      .setContentIntent(pi)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  companion object {
    private const val CHANNEL = "pingup_ongoing_call"
    private const val NOTIFICATION_ID = 7301
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_VIDEO = "video"

    fun start(ctx: Context, title: String, video: Boolean) {
      // no microphone permission → no media to protect (and startForeground would throw on Android 14+)
      if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return
      val i = Intent(ctx, PingUpCallService::class.java).putExtra(EXTRA_TITLE, title).putExtra(EXTRA_VIDEO, video)
      try {
        ContextCompat.startForegroundService(ctx, i)
      } catch (e: Exception) {
        // background start not allowed: nothing to do, the call keeps running while the app is open
      }
    }

    fun stop(ctx: Context) {
      ctx.stopService(Intent(ctx, PingUpCallService::class.java))
    }
  }
}
