package app.pingup.notify

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Runs the 'PingUpMessages' JavaScript task (src/lib/bg/messageTask.ts) while Vaanio is closed: decrypts a pushed
 *  message into its notification, or sends a notification reply. Short-lived, never a foreground service. */
class MessageTaskService : HeadlessJsTaskService() {
  private val main = Handler(Looper.getMainLooper())
  /** notification replies this service was started for: only these may be marked "not sent" when it ends */
  private val owned = mutableSetOf<String>()
  /** a JavaScript runtime that never starts (low memory) must not keep the service and its wake lock */
  private val hardStop = Runnable {
    MessageTask.ended(applicationContext)
    stopSelf()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    main.removeCallbacks(hardStop)
    main.postDelayed(hardStop, MessageTask.HARD_STOP_MS)
    return try {
      super.onStartCommand(intent, flags, startId)
      START_NOT_STICKY
    } catch (_: Exception) {
      MessageTask.ended(applicationContext)
      stopSelf()
      START_NOT_STICKY
    }
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val extras = intent?.extras ?: return null
    extras.getString("replyId")?.let { synchronized(owned) { owned.add(it) } }
    return MessageTask.config(extras)
  }

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    MessageTask.ended(applicationContext)
    super.onHeadlessJsTaskFinish(taskId)
  }

  override fun onDestroy() {
    main.removeCallbacks(hardStop)
    // this service's runs are over: a reply of theirs that JavaScript never settled says "not sent"
    val mine = synchronized(owned) { owned.toList().also { owned.clear() } }
    ReplyDrafts.failOwned(applicationContext, mine)
    super.onDestroy()
  }
}

object MessageTask {
  /** registered in src/lib/bg/registerTasks.ts */
  private const val TASK = "PingUpMessages"
  /** the JS side gives up after 14 s; this is the task's hard stop, and the service's a little later */
  private const val TIMEOUT_MS = 20_000L
  internal const val HARD_STOP_MS = 25_000L
  private const val PREFS = "pingup_bgtask"
  private val main = Handler(Looper.getMainLooper())

  internal fun config(extras: Bundle) = HeadlessJsTaskConfig(TASK, Arguments.fromBundle(extras), TIMEOUT_MS, true)

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** A message push with Vaanio not in front: its text replaces "New message" once decrypted. */
  fun onPush(ctx: Context, chatId: String) {
    val p = prefs(ctx)
    // JavaScript failed to run twice in a row (a 2 GB phone): plain notifications for a while, then try again
    if (!Caps.headlessAllowed(p.getInt("failures", 0), System.currentTimeMillis() - p.getLong("failedAt", 0))) return
    val extras = Bundle().apply { putString("mode", "sync"); putString("chatId", chatId) }
    // a high-priority push may start a service; a lowered one can't: it runs on its own thread, never the push's
    if (!start(ctx, extras)) runAside(ctx, extras)
  }

  /** "Mark as read" on a notification: a short run sends the read receipts (if they're on) the usual way. */
  fun onRead(ctx: Context, chatId: String) {
    val extras = Bundle().apply { putString("mode", "read"); putString("chatId", chatId) }
    if (!start(ctx, extras)) runAside(ctx, extras)
  }

  /** The fallback without blocking the caller: runHere on a thread of its own (the push thread stays free). */
  fun runAside(ctx: Context, extras: Bundle) {
    val app = ctx.applicationContext
    Thread({ try { runHere(app, extras, Caps.fallbackWaitMs(Caps.lowRam(app))) } catch (_: Exception) {} }, "pingup-bg").start()
  }

  /** Starts the headless service. False when Android refuses a background start. */
  fun start(ctx: Context, extras: Bundle): Boolean = try {
    began(ctx)
    ctx.startService(Intent(ctx, MessageTaskService::class.java).putExtras(extras))
    HeadlessJsTaskService.acquireWakeLockNow(ctx)
    true
  } catch (_: Exception) {
    false
  }

  /** The fallback: runs the task in this process and blocks the calling (background) thread until it ends or
   *  `waitMs` passes. Never on the main thread. True when it finished. */
  fun runHere(ctx: Context, extras: Bundle, waitMs: Long): Boolean {
    if (Looper.myLooper() == Looper.getMainLooper()) return false
    val host = try { (ctx.applicationContext as? ReactApplication)?.reactHost } catch (_: Exception) { null } ?: return false
    began(ctx)
    val done = CountDownLatch(1)
    main.post {
      try {
        val now = host.currentReactContext
        if (now != null) begin(now, extras, done)
        else {
          host.addReactInstanceEventListener(object : ReactInstanceEventListener {
            override fun onReactContextInitialized(context: ReactContext) {
              host.removeReactInstanceEventListener(this)
              begin(context, extras, done)
            }
          })
          host.start()
        }
      } catch (_: Exception) {
        done.countDown()
      }
    }
    val finished = try { done.await(waitMs, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { false }
    ended(ctx)
    // only this run's own reply can be "not sent" (a sync run never fails another run's reply)
    extras.getString("replyId")?.let { ReplyDrafts.failOwned(ctx, listOf(it)) }
    return finished
  }

  private fun begin(context: ReactContext, extras: Bundle, done: CountDownLatch) {
    UiThreadUtil.runOnUiThread {
      try {
        val tasks = HeadlessJsTaskContext.getInstance(context)
        var id = -1
        tasks.addTaskEventListener(object : HeadlessJsTaskEventListener {
          override fun onHeadlessJsTaskStart(taskId: Int) {}
          override fun onHeadlessJsTaskFinish(taskId: Int) {
            if (taskId != id) return
            tasks.removeTaskEventListener(this)
            done.countDown()
          }
        })
        id = tasks.startTask(config(extras))
      } catch (_: Exception) {
        done.countDown()
      }
    }
  }

  /* ---- did JavaScript run? (it calls done() at the end of a run) ---- */

  @Synchronized
  private fun began(ctx: Context) {
    prefs(ctx).edit().putBoolean("running", true).putBoolean("reported", false).apply()
  }

  /** from JavaScript: the run got through (decrypted, or nothing waited) */
  @Synchronized
  fun done(ctx: Context) {
    prefs(ctx).edit().putBoolean("reported", true).putInt("failures", 0).apply()
  }

  /** the run is over: no report means JavaScript didn't start or was killed (replies: failOwned, per run) */
  @Synchronized
  fun ended(ctx: Context) {
    val p = prefs(ctx)
    if (!p.getBoolean("running", false)) return
    val ok = p.getBoolean("reported", false)
    val e = p.edit().putBoolean("running", false)
    if (!ok) e.putInt("failures", p.getInt("failures", 0) + 1).putLong("failedAt", System.currentTimeMillis())
    e.apply()
  }
}
