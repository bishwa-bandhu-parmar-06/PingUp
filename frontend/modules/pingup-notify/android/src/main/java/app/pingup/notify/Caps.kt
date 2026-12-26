package app.pingup.notify

import android.app.ActivityManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build

/** Which way each message feature works on this phone, from (Android version, maker). The same rules as
 *  src/lib/bg/capsCore.ts, which unit-tests them (Samsung A04, Redmi 9A, API 24–34). */
object Caps {
  const val MUTABLE_REPLY_SDK = 31
  const val SERVICE_LIMIT_SDK = 26
  const val NOTIFY_PERMISSION_SDK = 33
  /** headless runs that failed in a row before a pause (a 2 GB phone can't start JavaScript in time) */
  const val MAX_FAILURES = 2
  const val FAILURE_PAUSE_MS = 30 * 60_000L

  val sdk: Int get() = Build.VERSION.SDK_INT
  val maker: String get() = Build.MANUFACTURER.orEmpty().trim().lowercase()

  /** "miui": Xiaomi's extraNotification count; "samsung": setNumber + the launcher's badge broadcast; else setNumber */
  fun badgeMode(maker: String = this.maker): String = when (maker) {
    "xiaomi", "redmi", "poco" -> "miui"
    "samsung" -> "samsung"
    else -> "number"
  }

  /** RemoteInput writes into the intent: mutable from Android 12, which requires saying so */
  fun replyFlags(sdk: Int = this.sdk): Int =
    PendingIntent.FLAG_UPDATE_CURRENT or (if (sdk >= MUTABLE_REPLY_SDK) PendingIntent.FLAG_MUTABLE else 0)

  /** Android 8+: a background service start needs the high-priority push (or notification tap) allowance */
  fun serviceStartLimited(sdk: Int = this.sdk) = sdk >= SERVICE_LIMIT_SDK

  /** after two failed runs in a row, pushes keep the plain text for a while (retried after the pause) */
  fun headlessAllowed(failures: Int, sinceLastFailureMs: Long) = failures < MAX_FAILURES || sinceLastFailureMs >= FAILURE_PAUSE_MS

  /** under 3 GB (Redmi 9A has 2): the in-push fallback waits longer for JavaScript to start */
  fun fallbackWaitMs(lowRam: Boolean) = if (lowRam) 9_500L else 8_000L

  fun lowRam(ctx: Context): Boolean = try {
    val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val info = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
    am.isLowRamDevice || info.totalMem < 3L * 1024 * 1024 * 1024
  } catch (_: Exception) {
    false
  }
}
