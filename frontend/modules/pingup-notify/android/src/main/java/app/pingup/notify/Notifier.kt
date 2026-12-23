package app.pingup.notify

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import org.json.JSONArray
import org.json.JSONObject

/** Builds every PingUp notification, from a push or from the running app.
 *  Settings come from SharedPreferences, so they apply even when JavaScript isn't running. */
object Notifier {
  private const val PREFS = "pingup_notify"
  private const val K_SETTINGS = "settings"
  private const val K_CHAT = "chat:"
  private const val K_SILENCE = "silence"
  private const val K_SILENCED = "silencedCalls"
  private const val K_PENDING_READS = "pendingReads"
  private const val K_SECURE = "secureScreen"
  private const val GROUP_MESSAGES = "app.pingup.messages"
  private const val SUMMARY_ID = 1
  const val CALL_ID = 2
  private const val MISSED_ID = 3
  const val EXTRA_ACTION = "pingup.callAction"
  const val EXTRA_CALL = "pingup.call"
  private val CHANNEL_BASES = Regex("^(msg|grp|call|status|other)_")
  private const val ACCENT = 0xFF8B1E3F.toInt()

  fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** { channels: [...], routes: { "message_0": "msg", … }, locked: [chatId], apiUrl } */
  fun settings(ctx: Context): JSONObject = try {
    JSONObject(prefs(ctx).getString(K_SETTINGS, null) ?: "{}")
  } catch (_: Exception) {
    JSONObject()
  }

  /* ------------------------------ channels ------------------------------ */

  /** Saves the settings and makes the channels match them (new ids for changed ones, old ones deleted). */
  fun sync(ctx: Context, json: String) {
    val s = JSONObject(json)
    prefs(ctx).edit().putString(K_SETTINGS, s.toString()).apply()
    ensureChannels(ctx, s)
  }

  private fun ensureChannels(ctx: Context, s: JSONObject) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    val specs = s.optJSONArray("channels") ?: return
    val keep = HashSet<String>()
    for (i in 0 until specs.length()) {
      val c = specs.getJSONObject(i)
      val id = c.getString("id")
      keep.add(id)
      if (nm.getNotificationChannel(id) != null) continue
      val ch = NotificationChannel(id, c.optString("name", "PingUp"), if (c.optInt("importance", 4) >= 4) NotificationManager.IMPORTANCE_HIGH else NotificationManager.IMPORTANCE_DEFAULT)
      ch.description = c.optString("description", "")
      val ringtone = c.optString("usage") == "ringtone"
      val attrs = AudioAttributes.Builder()
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .setUsage(if (ringtone) AudioAttributes.USAGE_NOTIFICATION_RINGTONE else AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
        .build()
      when (val sound = c.optString("sound", "default")) {
        "none" -> ch.setSound(null, null)
        "default" -> ch.setSound(if (ringtone) Settings.System.DEFAULT_RINGTONE_URI else Settings.System.DEFAULT_NOTIFICATION_URI, attrs)
        else -> ch.setSound(Uri.parse(sound), attrs)
      }
      val vib = c.optJSONArray("vibration")
      if (vib == null || vib.length() < 2) {
        ch.enableVibration(false)
      } else {
        ch.enableVibration(true)
        ch.vibrationPattern = LongArray(vib.length()) { vib.getLong(it) }
      }
      val light = c.optString("lightColor", "")
      if (light.startsWith("#")) {
        ch.enableLights(true)
        ch.lightColor = Color.parseColor(light)
      } else {
        ch.enableLights(false)
      }
      ch.setShowBadge(true)
      if (ringtone) ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      nm.createNotificationChannel(ch)
    }
    for (old in nm.notificationChannels) {
      if (CHANNEL_BASES.containsMatchIn(old.id) && old.id !in keep) nm.deleteNotificationChannel(old.id)
    }
  }

  /** "msg" → "msg_3k2j9", from the saved settings (defaults before the app first synced). */
  fun channelId(ctx: Context, base: String): String {
    val specs = settings(ctx).optJSONArray("channels")
    if (specs != null) for (i in 0 until specs.length()) {
      val c = specs.getJSONObject(i)
      if (c.optString("base") == base) return c.getString("id")
    }
    // never synced yet (first push right after install): a plain default channel
    val id = "${base}_default"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = ctx.getSystemService(NotificationManager::class.java)
      if (nm?.getNotificationChannel(id) == null) {
        val call = base == "call"
        val ch = NotificationChannel(id, if (call) "Incoming calls" else "Messages", NotificationManager.IMPORTANCE_HIGH)
        if (call) ch.setSound(Settings.System.DEFAULT_RINGTONE_URI, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
        nm?.createNotificationChannel(ch)
      }
    }
    return id
  }

  /** Which channel a push goes to: null = the user turned this kind off (e.g. reaction notifications). */
  fun route(ctx: Context, kind: String, group: Boolean): String? {
    val routes = settings(ctx).optJSONObject("routes") ?: return when (kind) {
      "message", "reaction" -> if (group) "grp" else "msg"
      "call", "group_call" -> "call"
      "status_mention", "status_reaction" -> "status"
      else -> "other"
    }
    val key = "${kind}_${if (group) 1 else 0}"
    if (!routes.has(key) || routes.isNull(key)) return null
    return routes.optString(key).ifEmpty { null }
  }

  private fun isLocked(ctx: Context, chatId: String): Boolean {
    val locked = settings(ctx).optJSONArray("locked") ?: return false
    for (i in 0 until locked.length()) if (locked.optString(i) == chatId) return true
    return false
  }

  fun appInForeground(ctx: Context): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  /* ------------------------------ intents ------------------------------ */

  private fun smallIcon(ctx: Context): Int {
    val id = ctx.resources.getIdentifier("notification_icon", "drawable", ctx.packageName)
    return if (id != 0) id else ctx.applicationInfo.icon
  }

  private fun flags() = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

  /** Opens a screen of the app (expo-router deep link), e.g. "chat/<id>", "calls", "chats". */
  private fun openLink(ctx: Context, path: String, req: Int): PendingIntent {
    val i = Intent(Intent.ACTION_VIEW, Uri.parse("pingup://$path")).setPackage(ctx.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(ctx, req, i, flags())
  }

  /** Launches the app (whichever launcher icon is enabled) with a call action in its extras. */
  private fun launchWithCall(ctx: Context, action: String, call: JSONObject, req: Int): PendingIntent {
    val i = (ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: Intent().setPackage(ctx.packageName))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_ACTION, action)
      .putExtra(EXTRA_CALL, call.toString())
    return PendingIntent.getActivity(ctx, req, i, flags())
  }

  private fun broadcast(ctx: Context, action: String, extras: Map<String, String>, req: Int): PendingIntent {
    val i = Intent(ctx, NotifyActionReceiver::class.java).setAction(action)
    for ((k, v) in extras) i.putExtra(k, v)
    return PendingIntent.getBroadcast(ctx, req, i, flags())
  }

  private fun notify(ctx: Context, tag: String?, id: Int, n: Notification) {
    try {
      NotificationManagerCompat.from(ctx).notify(tag, id, n)
    } catch (_: SecurityException) {
      // notifications not allowed (Android 13+ permission off)
    }
  }

  /* ------------------------------ chats ------------------------------ */

  private fun chatKey(chatId: String) = K_CHAT + chatId
  private fun chatNotifId(chatId: String) = 1000 + (chatId.hashCode() and 0x7ffffff)

  /** A message or reaction in a chat. `text` is the decrypted preview, or "New message" from a push. */
  fun showChat(ctx: Context, chatId: String, kind: String, group: Boolean, title: String, sender: String, text: String, preview: Boolean) {
    val base = route(ctx, kind, group) ?: return
    val channel = channelId(ctx, base)
    val p = prefs(ctx)
    val stored = try { JSONObject(p.getString(chatKey(chatId), null) ?: "{}") } catch (_: Exception) { JSONObject() }
    val count = stored.optInt("count", 0) + 1
    val lines = stored.optJSONArray("lines") ?: JSONArray()
    lines.put(JSONObject().put("s", sender).put("t", text.take(300)).put("p", preview).put("at", System.currentTimeMillis()))
    while (lines.length() > 7) lines.remove(0)
    p.edit().putString(chatKey(chatId), JSONObject().put("count", count).put("lines", lines).put("title", title).put("group", group).toString()).apply()

    val b = NotificationCompat.Builder(ctx, channel)
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setAutoCancel(true)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setGroup(GROUP_MESSAGES)
      .setNumber(count)
      .setWhen(System.currentTimeMillis())
      .setShowWhen(true)
      .setDeleteIntent(broadcast(ctx, NotifyActionReceiver.ACTION_DISMISS_CHAT, mapOf("chatId" to chatId), chatNotifId(chatId)))

    if (isLocked(ctx, chatId)) {
      // Chat lock: never who or what
      b.setContentTitle("PingUp")
        .setContentText(if (count == 1) "1 new message" else "$count new messages")
        .setContentIntent(openLink(ctx, "chats", chatNotifId(chatId)))
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
    } else {
      b.setContentIntent(openLink(ctx, "chat/$chatId", chatNotifId(chatId)))
      // WhatsApp-style buttons. Replies are end-to-end encrypted by the app, so Reply opens the chat;
      // Mark as read works without opening PingUp (the read receipt goes out when the app next connects)
      b.addAction(0, "Reply", openLink(ctx, "chat/$chatId", chatNotifId(chatId) + 1))
      b.addAction(0, "Mark as read", broadcast(ctx, NotifyActionReceiver.ACTION_MARK_READ, mapOf("chatId" to chatId), chatNotifId(chatId) + 2))
      var anyPreview = false
      for (i in 0 until lines.length()) if (lines.getJSONObject(i).optBoolean("p")) anyPreview = true
      if (anyPreview) {
        val me = Person.Builder().setName("You").build()
        val style = NotificationCompat.MessagingStyle(me).setGroupConversation(group)
        if (group) style.setConversationTitle(title)
        for (i in 0 until lines.length()) {
          val l = lines.getJSONObject(i)
          style.addMessage(l.optString("t"), l.optLong("at"), Person.Builder().setName(l.optString("s").ifEmpty { title }).build())
        }
        b.setStyle(style)
        b.setContentTitle(title).setContentText(text)
      } else {
        val body = if (count == 1) text else "$count new messages"
        b.setContentTitle(title).setContentText(body)
      }
      b.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(
          NotificationCompat.Builder(ctx, channel).setSmallIcon(smallIcon(ctx)).setColor(ACCENT)
            .setContentTitle("PingUp").setContentText(if (count == 1) "1 new message" else "$count new messages").build()
        )
    }
    notify(ctx, "chat", chatNotifId(chatId), b.build())
    summary(ctx, channel)
  }

  /** Bundles several chats under one "PingUp" header (silent: each chat already alerted). */
  private fun summary(ctx: Context, channel: String) {
    val p = prefs(ctx)
    val chats = p.all.keys.count { it.startsWith(K_CHAT) }
    if (chats < 2) return
    val total = p.all.filterKeys { it.startsWith(K_CHAT) }.values.sumOf { v -> try { JSONObject(v as String).optInt("count", 1) } catch (_: Exception) { 1 } }
    val n = NotificationCompat.Builder(ctx, channel)
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle("PingUp")
      .setContentText("$total messages from $chats chats")
      .setStyle(NotificationCompat.InboxStyle().setSummaryText("$total messages from $chats chats"))
      .setGroup(GROUP_MESSAGES)
      .setGroupSummary(true)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setAutoCancel(true)
      .setContentIntent(openLink(ctx, "chats", SUMMARY_ID))
      .build()
    notify(ctx, "summary", SUMMARY_ID, n)
  }

  fun forgetChat(ctx: Context, chatId: String) {
    prefs(ctx).edit().remove(chatKey(chatId)).apply()
    if (prefs(ctx).all.keys.none { it.startsWith(K_CHAT) }) NotificationManagerCompat.from(ctx).cancel("summary", SUMMARY_ID)
  }

  fun cancelChat(ctx: Context, chatId: String) {
    NotificationManagerCompat.from(ctx).cancel("chat", chatNotifId(chatId))
    forgetChat(ctx, chatId)
  }

  /** "Mark as read" from a notification: gone now; the app marks the chat read when it next runs. */
  fun markReadLater(ctx: Context, chatId: String) {
    cancelChat(ctx, chatId)
    val p = prefs(ctx)
    val list = try { JSONArray(p.getString(K_PENDING_READS, "[]")) } catch (_: Exception) { JSONArray() }
    for (i in 0 until list.length()) if (list.optString(i) == chatId) return
    list.put(chatId)
    while (list.length() > 200) list.remove(0)
    p.edit().putString(K_PENDING_READS, list.toString()).apply()
  }

  /** Chats marked read from notifications since the app last asked (read once). */
  fun consumePendingReads(ctx: Context): List<String> {
    val p = prefs(ctx)
    val list = try { JSONArray(p.getString(K_PENDING_READS, "[]")) } catch (_: Exception) { JSONArray() }
    p.edit().remove(K_PENDING_READS).apply()
    return (0 until list.length()).map { list.optString(it) }.filter { it.isNotEmpty() }
  }

  /** App lock on: no screenshots / screen recording, and a blank preview in Recent apps (FLAG_SECURE). */
  fun setSecure(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean(K_SECURE, on).apply()
  }
  fun secure(ctx: Context) = prefs(ctx).getBoolean(K_SECURE, false)

  fun cancelAll(ctx: Context) {
    val p = prefs(ctx)
    val e = p.edit()
    for (k in p.all.keys) if (k.startsWith(K_CHAT)) e.remove(k)
    e.remove("missed").apply()
    NotificationManagerCompat.from(ctx).cancelAll()
  }

  /* ------------------------------ calls ------------------------------ */

  /** Where "Decline" tells the server, using the push's one-call token (no sign-in needed). */
  private fun declineUrl(ctx: Context, call: JSONObject): String {
    call.optString("declineUrl").let { if (it.isNotEmpty()) return it }
    val api = settings(ctx).optString("apiUrl").trimEnd('/')
    val id = Uri.encode(call.optString("callId"))
    if (api.isEmpty() || id.isEmpty() || call.optString("token").isEmpty()) return ""
    return if (call.optBoolean("group")) "$api/api/v1/group-calls/$id/decline-from-push" else "$api/api/v1/calls/$id/decline-from-push"
  }

  /** Incoming call: rings over the lock screen until answered, declined, cancelled or `timeoutMs` passes.
   *  call = { callId, chatId, media, callerId, name, token?, declineUrl?, group?, caller? } */
  fun showCall(ctx: Context, call: JSONObject, timeoutMs: Long) {
    val callId = call.optString("callId")
    if (callId.isEmpty()) return
    val channel = channelId(ctx, route(ctx, "call", false) ?: "call")
    val name = call.optString("name").ifEmpty { "PingUp" }
    val video = call.optString("media") == "video"
    val group = call.optBoolean("group")
    val callerName = call.optString("caller")
    val text = when {
      !group -> if (video) "Incoming video call" else "Incoming voice call"
      callerName.isNotEmpty() && callerName != name -> "$callerName · Incoming group ${if (video) "video" else "voice"} call"
      else -> "Incoming group ${if (video) "video" else "voice"} call"
    }
    val caller = Person.Builder().setName(name).setImportant(true).build()
    val open = launchWithCall(ctx, "open", call, 20)
    val answer = launchWithCall(ctx, "answer", call, 21)
    val decline = broadcast(ctx, NotifyActionReceiver.ACTION_DECLINE, mapOf("callId" to callId, "url" to declineUrl(ctx, call), "token" to call.optString("token")), 22)

    val b = NotificationCompat.Builder(ctx, channel)
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(name)
      .setContentText(text)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setContentIntent(open)
      .setFullScreenIntent(open, true)
      .setTimeoutAfter(timeoutMs.coerceIn(5_000, 120_000))
      .addPerson(caller)
    val n = try {
      b.setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer).setIsVideo(video)).build()
    } catch (_: Exception) {
      b.setStyle(null)
        .addAction(0, "Decline", decline)
        .addAction(0, "Answer", answer)
        .build()
    }
    n.flags = n.flags or Notification.FLAG_INSISTENT
    prefs(ctx).edit().putString("ringing", callId).apply()
    notify(ctx, "call", CALL_ID, n)
  }

  /** Silence unknown callers while PingUp is closed: { on, contacts: [userId] } written by the app.
   *  A silenced call doesn't ring; its id is kept so the Calls tab can label it. */
  fun silenceCall(ctx: Context, callId: String?, callerId: String?): Boolean {
    val raw = prefs(ctx).getString(K_SILENCE, null) ?: return false
    val s = try { JSONObject(raw) } catch (_: Exception) { return false }
    if (!s.optBoolean("on") || callerId.isNullOrEmpty()) return false
    val contacts = s.optJSONArray("contacts") ?: JSONArray()
    for (i in 0 until contacts.length()) if (contacts.optString(i) == callerId) return false
    if (!callId.isNullOrEmpty()) {
      val list = try { JSONArray(prefs(ctx).getString(K_SILENCED, "[]")) } catch (_: Exception) { JSONArray() }
      list.put(callId)
      while (list.length() > 100) list.remove(0)
      prefs(ctx).edit().putString(K_SILENCED, list.toString()).apply()
    }
    return true
  }

  fun setSilence(ctx: Context, json: String) {
    prefs(ctx).edit().putString(K_SILENCE, json).apply()
  }

  fun silencedCalls(ctx: Context): String = prefs(ctx).getString(K_SILENCED, "[]") ?: "[]"

  fun cancelCall(ctx: Context, callId: String?) {
    val ringing = prefs(ctx).getString("ringing", null)
    if (callId != null && ringing != null && ringing != callId) return
    prefs(ctx).edit().remove("ringing").apply()
    NotificationManagerCompat.from(ctx).cancel("call", CALL_ID)
  }

  fun showMissedCall(ctx: Context, name: String, media: String, group: Boolean = false) {
    val p = prefs(ctx)
    val missed = try { JSONArray(p.getString("missed", "[]")) } catch (_: Exception) { JSONArray() }
    missed.put(JSONObject().put("n", name).put("m", media).put("at", System.currentTimeMillis()))
    while (missed.length() > 20) missed.remove(0)
    p.edit().putString("missed", missed.toString()).apply()
    val count = missed.length()
    val text = if (count == 1) "Missed ${if (group) "group " else ""}${if (media == "video") "video" else "voice"} call" else "$count missed calls"
    val n = NotificationCompat.Builder(ctx, channelId(ctx, "other"))
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(if (count == 1) name else "PingUp")
      .setContentText(text)
      .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
      .setNumber(count)
      .setAutoCancel(true)
      .setContentIntent(openLink(ctx, "calls", MISSED_ID))
      .setDeleteIntent(broadcast(ctx, NotifyActionReceiver.ACTION_DISMISS_MISSED, emptyMap(), MISSED_ID))
      .build()
    notify(ctx, "missed", MISSED_ID, n)
  }

  fun cancelMissedCalls(ctx: Context) {
    prefs(ctx).edit().remove("missed").apply()
    NotificationManagerCompat.from(ctx).cancel("missed", MISSED_ID)
  }

  /* ------------------------------ other ------------------------------ */

  /** Status mentions / reactions, scheduled-call changes, group calls, reminders. */
  fun showSimple(ctx: Context, kind: String, title: String, text: String, link: String, tag: String) {
    val base = route(ctx, kind, false) ?: return
    val n = NotificationCompat.Builder(ctx, channelId(ctx, base))
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(title)
      .setContentText(text)
      .setAutoCancel(true)
      .setCategory(if (kind == "group_call") NotificationCompat.CATEGORY_CALL else NotificationCompat.CATEGORY_SOCIAL)
      .setContentIntent(openLink(ctx, link, tag.hashCode() and 0xffff))
      .build()
    notify(ctx, tag, tag.hashCode(), n)
  }
}
