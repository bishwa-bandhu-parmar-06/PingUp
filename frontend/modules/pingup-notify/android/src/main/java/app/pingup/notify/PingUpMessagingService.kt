package app.pingup.notify

import android.content.Context
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.triggers.DateTrigger
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.SharedPreferencesNotificationsStore
import org.json.JSONObject

/** Every FCM push lands here first and is shown natively, without waiting for JavaScript.
 *  Pushes never contain message content: h = title, b = body. */
class PingUpMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val d = remoteMessage.data
    try {
      handle(d)
    } catch (_: Exception) {
      // a bad push never crashes the app
    }
    // after the alert, so it is never held up: ✓✓ for the sender
    try { DeliveryAck.send(applicationContext, d["to"], d["dk"]) } catch (_: Exception) {}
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
        // home-screen widget +1 (never for a locked chat, never content)
        if (type == "message" && !Notifier.isLocked(ctx, chatId)) try { WidgetBump.message(ctx, chatId) } catch (_: Exception) {}
        val group = d["group"] == "1"
        // group bodies are "<sender>: <what>"; the what is rebuilt in the app language
        val sender = if (group) body.substringBeforeLast(": ", "") else title
        val server = if (group && body.contains(": ")) body.substringAfterLast(": ") else body
        val text = if (type == "reaction") PushText.body(ctx, type, d, server) else PushText.messageBody(ctx, d["kind"], server)
        // the running app may have shown this message already (with its real preview)
        val mid = if (type == "message") d["mid"] else null
        Notifier.showChat(ctx, chatId, type, group, title, sender, text, false, mid)
      }
      // a muted chat: nothing to show, only the delivery confirmation below
      "delivered" -> {}
      "call" -> {
        // Silence unknown callers: no ring, no full-screen alert (the missed-call notification follows)
        if (Notifier.silenceCall(ctx, d["callId"], d["callerId"])) return
        val call = JSONObject()
          .put("callId", d["callId"]).put("chatId", d["chatId"]).put("media", d["media"]).put("callerId", d["callerId"])
          .put("name", title).put("token", d["dt"])
        Notifier.showCall(ctx, call, Notifier.settings(ctx).optLong("ringMs", 45_000))
      }
      "group_call" -> {
        // the open app rings over its own connection, unless the server says it never answered there
        if (foreground && d["late"] != "1") return
        val roomId = d["roomId"] ?: return
        val chatId = d["chatId"].orEmpty()
        // Silence unknown callers: a call from one of my groups is never "unknown"; a call someone
        // started with me and others is, when the caller isn't a saved contact
        if (chatId.isEmpty() && Notifier.silenceCall(ctx, roomId, d["callerId"])) return
        val call = JSONObject()
          .put("callId", roomId).put("chatId", chatId).put("media", d["media"]).put("callerId", d["callerId"])
          .put("name", d["groupName"].orEmpty().ifEmpty { title }).put("caller", title)
          .put("group", true).put("token", d["dt"]).put("again", d["again"] == "1")
        Notifier.showCall(ctx, call, Notifier.settings(ctx).optLong("ringMs", 45_000))
      }
      "missed_call" -> {
        // the caller hung up (or nobody answered): the ring and the incoming-call screen stop at once
        Notifier.callOver(ctx, d["callId"])
        CallTelecom.ringEnded(d["callId"])
        if (!foreground) Notifier.showMissedCall(ctx, title, d["media"] ?: "voice", d["group"] == "1", d["callId"])
      }
      "call_event" -> if (!foreground) {
        d["eventId"]?.let { updateReminders(ctx, it, d["kind"], d["startsAt"]?.toLongOrNull(), body) }
        Notifier.showSimple(ctx, type, title, PushText.body(ctx, type, d, body), "calls", "event:${d["eventId"]}")
      }
      "status_mention", "status_reaction" -> if (!foreground) Notifier.showSimple(ctx, type, title, PushText.body(ctx, type, d, body), if (type == "status_reaction") "my-status" else "updates", "status:${d["statusId"]}:$type")
      // a stranger wrote: one silent summary that replaces itself, no sender name
      "message_request" -> if (!foreground) Notifier.showQuiet(ctx, PushText.requestsTitle(ctx), PushText.body(ctx, type, d, body), "message-requests", "message_requests")
      // shown with the app open too: the app has no banner for it
      "scheduled_failed" -> Notifier.showScheduledFailed(ctx, d["chatId"], d["chatName"])
      // the open app toasts this itself
      "status_schedule_failed" -> if (!foreground) Notifier.showStatusScheduleFailed(ctx)
    }
  }

  /** A scheduled call was cancelled or changed while PingUp is closed: its saved reminders (callEventAlarms.ts) are
   *  removed, or moved with the new start time. Without a time to compare they stay. */
  private fun updateReminders(ctx: Context, eventId: String, kind: String?, startsAt: Long?, text: String) {
    try {
      val prefix = "call-event:$eventId:"
      val saved = SharedPreferencesNotificationsStore(ctx).allNotificationRequests.filter { it.identifier.startsWith(prefix) }
      if (saved.isEmpty()) return
      // older servers send no kind, only the text
      if (kind == "cancelled" || kind == "removed" || (kind == null && text.startsWith("Cancelled"))) {
        NotificationsService.removeScheduledNotifications(ctx, saved.map { it.identifier })
        return
      }
      if (startsAt == null) return
      for (r in saved) {
        val data = r.content.body ?: continue
        val trigger = r.trigger as? DateTrigger ?: continue
        val before = data.optLong("startsAt", startsAt)
        if (before == startsAt) continue
        data.put("startsAt", startsAt)
        // same id: replaces the old alarm; one that would be in the past is dropped
        val moved = DateTrigger(trigger.channelId, trigger.timestamp + startsAt - before, trigger.alarmClock)
        NotificationsService.schedule(ctx, NotificationRequest(r.identifier, r.content, moved))
      }
    } catch (_: Exception) {
      // the change itself is still shown
    }
  }
}
