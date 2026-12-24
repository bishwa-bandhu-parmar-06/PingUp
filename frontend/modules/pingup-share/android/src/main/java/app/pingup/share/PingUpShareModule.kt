package app.pingup.share

import android.content.Intent
import android.os.Bundle
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors

/** Share → PingUp: reads ACTION_SEND / ACTION_SEND_MULTIPLE on cold start and while running, copies the content
 *  into the cache, then hands it to JS (getPending on start, onShare while running). */
class PingUpShareModule : Module() {
  private val io = Executors.newSingleThreadExecutor()
  @Volatile private var pending: Bundle? = null

  private fun toBundle(s: ShareIntake.Share) = Bundle().apply {
    putString("id", s.id)
    s.text?.let { putString("text", it) }
    s.subject?.let { putString("subject", it) }
    s.shortcutId?.let { putString("shortcutId", it) }
    putParcelableArrayList("files", ArrayList(s.files.map { f ->
      Bundle().apply { putString("uri", f.uri); putString("name", f.name); putString("mimeType", f.mimeType); putDouble("size", f.size.toDouble()) }
    }))
    putParcelableArrayList("skipped", ArrayList(s.skipped.map { k -> Bundle().apply { putString("name", k.name); putString("reason", k.reason) } }))
  }

  private fun take(intent: Intent?) {
    if (!ShareIntake.isShare(intent)) return
    val ctx = appContext.reactContext?.applicationContext ?: return
    val copy = Intent(intent)
    val activity = appContext.currentActivity
    // handled once: a recreated activity must not share it again
    activity?.intent = Intent(Intent.ACTION_MAIN)
    // with no EXTRA_REFERRER on the intent, referrer is the real launcher (not spoofable)
    val sheet = try { ShareIntake.fromSharesheet(activity?.referrer?.host) } catch (_: Exception) { false }
    io.execute {
      val b = try { toBundle(ShareIntake.read(ctx, copy, sheet)) } catch (_: Exception) { null } ?: return@execute
      pending = b
      sendEvent("onShare", b)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PingUpShare")
    Events("onShare")

    OnCreate { take(appContext.currentActivity?.intent) }
    OnActivityEntersForeground { take(appContext.currentActivity?.intent) }
    OnNewIntent { intent -> take(intent) }

    /** The share that arrived before JS was listening (null = none). */
    Function("getPending") { pending }
    /** JS took it: forget it (its files stay until clear). */
    Function("consume") { id: String ->
      if (pending?.getString("id") == id) pending = null
      Unit
    }
    /** Delete shares older than a day (app start), keeping the one still on screen. */
    AsyncFunction("prune") { keep: String? ->
      appContext.reactContext?.applicationContext?.let { ShareIntake.prune(it, keep ?: pending?.getString("id"), 86_400_000L) }
    }
    /** Delete copied files: one share, or all (logout / clear local data). */
    AsyncFunction("clear") { id: String? ->
      appContext.reactContext?.applicationContext?.let { ShareIntake.clear(it, id) }
      if (id == null || pending?.getString("id") == id) pending = null
      Unit
    }
  }
}
