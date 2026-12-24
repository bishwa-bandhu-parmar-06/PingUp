package app.pingup.notify

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.annotation.RequiresApi
import org.json.JSONArray
import org.json.JSONObject

/** Why PingUp last stopped (crash, freeze, killed), for the diagnostics log. Stays on this phone;
 *  JavaScript reads it once on the next start and redacts it before writing. */
object CrashLog {
  private const val PREFS = "pingup_crashes"
  private const val K_LAST = "last"
  private const val K_SEEN = "seen"
  private const val MAX_FRAMES = 12
  private const val WEEK_MS = 7 * 24 * 3600 * 1000L
  private var installed = false

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun install(ctx: Context) {
    if (installed) return
    installed = true
    val app = ctx.applicationContext
    val before = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try { save(app, error) } catch (_: Throwable) { /* the crash itself matters more */ }
      before?.uncaughtException(thread, error)
    }
  }

  private fun save(ctx: Context, error: Throwable) {
    var root = error
    var depth = 0
    while (depth++ < 10) root = root.cause ?: break
    val frames = JSONArray()
    root.stackTrace.take(MAX_FRAMES).forEach { frames.put("${it.className}.${it.methodName}(${it.fileName ?: "?"}:${it.lineNumber})") }
    val out = JSONObject()
      .put("reason", "crash").put("time", System.currentTimeMillis())
      .put("error", root.javaClass.name).put("message", (root.message ?: "").take(500)).put("frames", frames)
    // the app is about to die: write it now
    prefs(ctx).edit().putString(K_LAST, out.toString()).commit()
  }

  /** Everything since the last call, oldest first (JSON array). */
  fun take(ctx: Context): String {
    val p = prefs(ctx)
    val now = System.currentTimeMillis()
    val seen = maxOf(p.getLong(K_SEEN, 0), now - WEEK_MS)
    val last = p.getString(K_LAST, null)?.let { try { JSONObject(it) } catch (_: Exception) { null } }
    p.edit().remove(K_LAST).putLong(K_SEEN, now).apply()
    val found = mutableListOf<JSONObject>()
    if (last != null) found.add(last)
    if (Build.VERSION.SDK_INT >= 30) {
      try { found.addAll(exits(ctx, seen, last?.optLong("time"))) } catch (_: Exception) { /* not available on this phone */ }
    }
    return JSONArray(found.sortedBy { it.optLong("time") }).toString()
  }

  @RequiresApi(30)
  private fun exits(ctx: Context, since: Long, savedCrashAt: Long?): List<JSONObject> {
    val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return emptyList()
    return am.getHistoricalProcessExitReasons(null, 0, 10).filter { it.timestamp > since }.mapNotNull { x ->
      // in the background Android closes apps all the time: only a stop while in use is a problem
      val inUse = x.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE
      val reason = when (x.reason) {
        // null when it was saved above, with its stack
        ApplicationExitInfo.REASON_CRASH -> if (savedCrashAt != null && Math.abs(x.timestamp - savedCrashAt) < 60_000) null else "crash"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "native_crash"
        ApplicationExitInfo.REASON_ANR -> "not_responding"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "start_failed"
        ApplicationExitInfo.REASON_LOW_MEMORY -> if (inUse) "low_memory" else null
        ApplicationExitInfo.REASON_SIGNALED -> if (inUse) "killed" else null
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> if (inUse) "too_much_battery" else null
        else -> null
      } ?: return@mapNotNull null
      val out = JSONObject().put("reason", reason).put("time", x.timestamp).put("status", x.status)
        .put("inUse", inUse).put("memoryMb", x.pss / 1024).put("message", (x.description ?: "").take(300))
      if (x.reason == ApplicationExitInfo.REASON_ANR) out.put("frames", JSONArray(mainThread(x)))
      out
    }
  }

  /** What the main thread was doing when the app froze. */
  @RequiresApi(30)
  private fun mainThread(x: ApplicationExitInfo): List<String> = try {
    x.traceInputStream?.bufferedReader()?.useLines { lines ->
      lines.take(5000).dropWhile { !it.startsWith("\"main\"") }.drop(1).takeWhile { it.isNotBlank() }
        .map { it.trim() }.filter { it.startsWith("at ") }.map { it.removePrefix("at ") }.take(MAX_FRAMES).toList()
    } ?: emptyList()
  } catch (_: Exception) {
    emptyList()
  }
}
