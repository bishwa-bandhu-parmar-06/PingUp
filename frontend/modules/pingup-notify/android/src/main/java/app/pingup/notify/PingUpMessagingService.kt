package app.pingup.notify

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import org.json.JSONObject

/**
 * Every FCM push lands here first, even with PingUp closed (data-only, high priority). The notification
 * is built natively at once — no waiting for JavaScript to start — then expo-notifications gets the
 * message too (push token refresh, JS listeners while the app runs).
 *
 * The server sends only who and which chat (messages are end-to-end encrypted): h = title, b = body.
 */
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
        val api = Notifier.settings(ctx).optString("apiUrl")
        if (api.isNotEmpty() && !d["callId"].isNullOrEmpty()) call.put("declineUrl", "$api/api/v1/calls/${d["callId"]}/decline-from-push")
        Notifier.showCall(ctx, call, Notifier.settings(ctx).optLong("ringMs", 45_000))
      }
      "missed_call" -> {
        Notifier.cancelCall(ctx, d["callId"])
        if (!foreground) Notifier.showMissedCall(ctx, title, d["media"] ?: "voice")
      }
      "group_call" -> if (!foreground) Notifier.showSimple(ctx, type, title, body, "calls", "groupcall:${d["roomId"]}")
      "call_event" -> if (!foreground) Notifier.showSimple(ctx, type, title, body, "calls", "event:${d["eventId"]}")
      "status_mention", "status_reaction" -> if (!foreground) Notifier.showSimple(ctx, type, title, body, if (type == "status_reaction") "my-status" else "updates", "status:${d["statusId"]}:$type")
    }
  }
}
