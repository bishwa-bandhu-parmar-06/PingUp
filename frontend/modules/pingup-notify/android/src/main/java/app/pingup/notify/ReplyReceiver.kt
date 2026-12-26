package app.pingup.notify

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import org.json.JSONObject

/** Reply typed into a chat notification, with PingUp closed. The text goes only to the background run on this
 *  phone, which encrypts and sends it (MessageTask); nothing is logged. */
class ReplyReceiver : BroadcastReceiver() {
  companion object {
    private const val ACTION = "app.pingup.notify.REPLY"
    private const val KEY_TEXT = "pingup.reply"
    private val SAFE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
    private const val MAX_TEXT = 4_096

    /** The Reply button with its text box (not for locked chats or message requests: the caller decides). */
    fun action(ctx: Context, chatId: String, req: Int, icon: Int): NotificationCompat.Action {
      val i = Intent(ctx, ReplyReceiver::class.java).setAction(ACTION).putExtra("chatId", chatId)
      // RemoteInput needs a mutable intent on Android 12+ (Caps); it is explicit, so only this receiver gets it
      val pi = PendingIntent.getBroadcast(ctx, req, i, Caps.replyFlags())
      val label = ctx.getString(R.string.pingup_push_reply)
      val input = RemoteInput.Builder(KEY_TEXT).setLabel(label).build()
      return NotificationCompat.Action.Builder(icon, label, pi)
        .addRemoteInput(input)
        .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
        .setShowsUserInterface(false)
        .setAllowGeneratedReplies(true)
        .build()
    }
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ACTION) return
    val ctx = context.applicationContext
    val chatId = intent.getStringExtra("chatId")?.takeIf { SAFE_ID.matches(it) } ?: return
    val text = try {
      RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_TEXT)?.toString()?.trim()?.take(MAX_TEXT)
    } catch (_: Exception) { null }
    if (text.isNullOrEmpty() || Notifier.isLocked(ctx, chatId)) {
      Notifier.repostChat(ctx, chatId)
      return
    }
    val replyId = "r" + System.currentTimeMillis().toString(36) + java.lang.Long.toString((Math.random() * Long.MAX_VALUE).toLong(), 36).take(10)
    // kept until sent: if it can't go from here, opening the chat puts it back in the message box
    ReplyDrafts.save(ctx, chatId, replyId, text)
    // replying reads the chat: its badge count goes; shown at once (ends Android's spinner)
    try { Badge.clear(ctx, chatId) } catch (_: Exception) {}
    Notifier.showMyReply(ctx, chatId, text, replyId)
    val extras = Bundle().apply {
      putString("mode", "reply")
      putString("chatId", chatId)
      putString("text", text)
      putString("replyId", replyId)
    }
    if (MessageTask.start(ctx, extras)) return
    // the service couldn't start: run it here, inside this broadcast's time; no luck → "tap to send from the chat"
    val pending = goAsync()
    Thread {
      try {
        MessageTask.runHere(ctx, extras, Caps.fallbackWaitMs(Caps.lowRam(ctx)))
      } catch (_: Exception) {
        ReplyDrafts.failOwned(ctx, listOf(replyId))
      } finally {
        pending.finish()
      }
    }.start()
  }
}

/** Notification replies not yet settled, one per reply id (app-private prefs): sending → sent or queued (removed)
 *  or failed. Only a failed one goes back into the chat's message box, once (consumeReplyDraft). */
object ReplyDrafts {
  private const val PREFS = "pingup_reply_drafts_v2"
  internal const val SENDING = "sending"
  internal const val FAILED = "failed"
  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  private fun all(ctx: Context): List<Pair<String, JSONObject>> = prefs(ctx).all.mapNotNull { (k, v) ->
    try { k to JSONObject(v as String) } catch (_: Exception) { null }
  }.sortedBy { it.second.optLong("at") }

  @Synchronized
  fun save(ctx: Context, chatId: String, replyId: String, text: String) {
    val j = JSONObject().put("c", chatId).put("t", text.take(4_096)).put("at", System.currentTimeMillis()).put("st", SENDING)
    prefs(ctx).edit().putString(replyId, j.toString()).apply()
  }

  /** sent, or queued in the message database (it goes out from there): this draft is done */
  @Synchronized
  fun remove(ctx: Context, replyId: String) {
    prefs(ctx).edit().remove(replyId).apply()
  }

  /** false when it's already settled (sent / queued / taken) */
  @Synchronized
  fun markFailed(ctx: Context, replyId: String): Boolean {
    val j = prefs(ctx).getString(replyId, null)?.let { try { JSONObject(it) } catch (_: Exception) { null } } ?: return false
    if (j.optString("st") == FAILED) return true
    prefs(ctx).edit().putString(replyId, j.put("st", FAILED).toString()).apply()
    return true
  }

  /** this chat's replies still waiting (reply id → draft) */
  @Synchronized
  fun forChat(ctx: Context, chatId: String): List<Pair<String, JSONObject>> = all(ctx).filter { it.second.optString("c") == chatId }

  /** Read by the chat screen: only failed replies (one still sending or queued would go twice), each once. */
  @Synchronized
  fun take(ctx: Context, chatId: String): String {
    val failed = forChat(ctx, chatId).filter { it.second.optString("st") == FAILED }
    if (failed.isEmpty()) return ""
    val e = prefs(ctx).edit()
    for ((id, _) in failed) e.remove(id)
    e.apply()
    return failed.joinToString("\n") { it.second.optString("t") }
  }

  /** a run ended: its own replies JavaScript never settled say "not sent" (other runs' replies are untouched) */
  fun failOwned(ctx: Context, replyIds: Collection<String>) {
    for (id in replyIds) {
      val j = synchronized(this) { prefs(ctx).getString(id, null)?.let { try { JSONObject(it) } catch (_: Exception) { null } } } ?: continue
      if (j.optString("st") == SENDING) Notifier.replyDone(ctx, j.optString("c"), id, "failed")
    }
  }
}
