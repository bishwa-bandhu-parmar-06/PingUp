package app.pingup.notify

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import org.json.JSONObject

/** Every FCM push lands here first and is shown natively, without waiting for JavaScript.
 *  Pushes never contain message content: h = title, b = body. */
class PingUpMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    try {
      handle(remoteMessage.data)
    } catch (_: Exception) {
      // a bad push never crashes the app
    }
    super.onMessageReceived(remoteMessage)
  }

  private fun handle(d: Map<String, String>) {
    val ctx = applicationContext
    val type = d["type"] ?: return
    val title = d["h"] ?: "PingUp"
    val body = d["b"] ?: ""
    val foreground = Notifier.appInForeground(ctx)
    when (type) {
      "message", "reaction" -> {
        // the open app syncs over its own connection and shows its own banner
        if (foreground) return
        val chatId = d["chatId"] ?: return
        val group = d["group"] == "1"
        val sender = if (group) body.substringBefore(": ", "") else title
        val text = if (group && body.contains(": ")) body.substringAfter(": ") else body
        Notifier.showChat(ctx, chatId, type, group, title, sender, text, false)
      }
      "call" -> {
        // Silence unknown callers: no ring, no full-screen alert (the missed-call notification follows)
        if (Notifier.silenceCall(ctx, d["callId"], d["callerId"])) return
        val call = JSONObject()
          .put("callId", d["callId"]).put("chatId", d["chatId"]).put("media", d["media"]).put("callerId", d["callerId"])
          .put("name", title).put("token", d["dt"])
        Notifier.showCall(ctx, call, Notifier.settings(ctx).optLong("ringMs", 45_000))
      }
      "group_call" -> {
        // the open app rings over its own connection
        if (foreground) return
        val roomId = d["roomId"] ?: return
        val chatId = d["chatId"].orEmpty()
        // Silence unknown callers: a call from one of my groups is never "unknown"; a call someone
        // started with me and others is, when the caller isn't a saved contact
        if (chatId.isEmpty() && Notifier.silenceCall(ctx, roomId, d["callerId"])) return
        val call = JSONObject()
          .put("callId", roomId).put("chatId", chatId).put("media", d["media"]).put("callerId", d["callerId"])
          .put("name", d["groupName"].orEmpty().ifEmpty { title }).put("caller", title)
          .put("group", true).put("token", d["dt"])
        Notifier.showCall(ctx, call, Notifier.settings(ctx).optLong("ringMs", 45_000))
      }
      "missed_call" -> {
        Notifier.cancelCall(ctx, d["callId"])
        if (!foreground) Notifier.showMissedCall(ctx, title, d["media"] ?: "voice", d["group"] == "1")
      }
      "call_event" -> if (!foreground) Notifier.showSimple(ctx, type, title, body, "calls", "event:${d["eventId"]}")
      "status_mention", "status_reaction" -> if (!foreground) Notifier.showSimple(ctx, type, title, body, if (type == "status_reaction") "my-status" else "updates", "status:${d["statusId"]}:$type")
    }
  }
}
