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
    // Vaanio closed: decrypt on the phone (a service or its own thread; never blocks this one)
    try { wake(d) } catch (_: Exception) {}
    // ✓✓ for the sender, sent off this thread so the next push (a call) is never held up
    try { DeliveryAck.sendAsync(applicationContext, d["to"], d["dk"]) } catch (_: Exception) {}
    super.onMessageReceived(remoteMessage)
  }

  /** A message waits on the relay: a short headless run fetches and decrypts it (muted chats wait for the next one). */
  private fun wake(d: Map<String, String>) {
    val type = d["type"]
    if (type != "message" && type != "reaction") return
    val chatId = d["chatId"]?.takeIf { it.isNotEmpty() && it.length <= 64 } ?: return
    if (Notifier.appInForeground(applicationContext)) return
    MessageTask.onPush(applicationContext, chatId)
  }

  private fun handle(d: Map<String, String>) {
    val ctx = applicationContext
    val type = d["type"] ?: return
    // the server sends the person's profile name; the name saved in this phone's contacts wins
    val saved = Notifier.savedName(ctx, d["senderId"] ?: d["callerId"])
    val title = d["h"] ?: "Vaanio"
    val person = saved ?: title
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
        val sender = saved ?: if (group) body.substringBeforeLast(": ", "") else title
        val server = if (group && body.contains(": ")) body.substringAfterLast(": ") else body
        val text = if (type == "reaction") PushText.body(ctx, type, d, server) else PushText.messageBody(ctx, d["kind"], server)
        // the running app may have shown it already; a reaction's id is its relay id too (one line, one sound)
        val mid = d["mid"]?.takeIf { it.isNotEmpty() && it.length <= 64 }
        Notifier.showChat(ctx, chatId, type, group, if (group) title else person, sender, text, false, mid)
      }
      // a muted chat: nothing to show, only the delivery confirmation below
      "delivered" -> {}
      "call" -> {
        // Silence unknown callers: no ring, no full-screen alert (the missed-call notification follows)
        if (Notifier.silenceCall(ctx, d["callId"], d["callerId"])) return
        val call = JSONObject()
          .put("callId", d["callId"]).put("chatId", d["chatId"]).put("media", d["media"]).put("callerId", d["callerId"])
          .put("name", person).put("token", d["dt"])
        // the server's ring deadline (ru): a push that arrives late rings only what is left, or not at all
        val ring = ringWindow(ctx, d)
        if (ring <= 0) return
        // ringing now: the caller sees "Ringing" (not "Calling…") at once
        if (Notifier.showCall(ctx, call, ring)) RingReceipt.send(ctx, call)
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
          .put("name", d["groupName"].orEmpty().ifEmpty { person }).put("caller", person)
          .put("group", true).put("token", d["dt"]).put("again", d["again"] == "1")
        val ring = ringWindow(ctx, d)
        if (ring <= 0) return
        Notifier.showCall(ctx, call, ring)
      }
      "missed_call" -> {
        // the caller hung up (or nobody answered): the ring and the incoming-call screen stop at once
        Notifier.callOver(ctx, d["callId"])
        CallTelecom.ringEnded(d["callId"])
        if (!foreground) Notifier.showMissedCall(ctx, if (d["group"] == "1") title else person, d["media"] ?: "voice", d["group"] == "1", d["callId"])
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

  /** ms a call push may ring: the app's limit cut to the server's deadline (0 = already over). */
  private fun ringWindow(ctx: Context, d: Map<String, String>): Long {
    val now = System.currentTimeMillis()
    val until = RingTime.local(d["ru"]?.toLongOrNull(), d["sa"]?.toLongOrNull(), now)
    return RingTime.window(Notifier.settings(ctx).optLong("ringMs", RingTime.DEFAULT_MS), until, now)
  }

  /** A scheduled call was cancelled or changed while Vaanio is closed: its saved reminders (callEventAlarms.ts) are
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
