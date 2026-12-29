package app.pingup.notify

import android.app.ActivityManager
import android.app.ActivityOptions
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
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import org.json.JSONArray
import org.json.JSONObject

/** Builds every Vaanio notification, from a push or from the running app.
 *  Settings come from SharedPreferences, so they apply even when JavaScript isn't running. */
object Notifier {
  private const val PREFS = "pingup_notify"
  private const val K_SETTINGS = "settings"
  private const val K_CHAT = "chat:"
  private const val K_SILENCE = "silence"
  private const val K_SILENCED = "silencedCalls"
  private const val K_PENDING_READS = "pendingReads"
  private const val K_SECURE = "secureScreen"
  private const val K_MISSED_IDS = "missedCallIds"
  private const val K_OVER = "callsOver"
  /** a call alert this late is for a ring that already stopped */
  private const val OVER_MS = 60_000L
  private const val GROUP_MESSAGES = "app.pingup.messages"
  private const val SUMMARY_ID = 1
  const val CALL_ID = 2
  private const val MISSED_ID = 3
  const val EXTRA_ACTION = "pingup.callAction"
  const val EXTRA_CALL = "pingup.call"
  /** when the call notification (and its buttons) was made: an old tap replayed later is ignored */
  const val EXTRA_AT = "pingup.callAt"
  private const val K_CALL_TAPS = "callTapsSeen"
  /** userId → E.164 of my saved contacts (on this phone only): DND exceptions for their calls */
  private const val K_CALLER_TEL = "callerTel"
  private const val K_SAVED_NAMES = "savedNames"
  private val CHANNEL_BASES = Regex("^(msg|grp|call|status|other)_")
  private const val QUIET_CHANNEL = "requests_quiet"
  /** PingUpCallService's ongoing-call channel */
  const val ONGOING_CHANNEL = "pingup_ongoing_call"
  private const val SCHEDULED_ID = 4
  private const val STATUS_SCHEDULE_ID = 5
  private val SAFE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
  private val TEL = Regex("^\\+?[0-9]{4,20}$")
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
      val existing = nm.getNotificationChannel(id)
      if (existing != null) {
        // renamed in place when the app language changes; the user's sound and other choices stay
        rename(nm, existing, c.optString("name", "Vaanio"), c.optString("description", ""))
        continue
      }
      val ch = NotificationChannel(id, c.optString("name", "Vaanio"), if (c.optInt("importance", 4) >= 4) NotificationManager.IMPORTANCE_HIGH else NotificationManager.IMPORTANCE_DEFAULT)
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

  /** Android lets an app change a channel's name and description; nothing else of the user's is touched. */
  private fun rename(nm: NotificationManager, ch: NotificationChannel, name: String, description: String? = null) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (ch.name?.toString() == name && (description == null || ch.description == description)) return
    ch.name = name
    if (description != null) ch.description = description
    try { nm.createNotificationChannel(ch) } catch (_: Exception) {}
  }

  private fun defaultName(ctx: Context, base: String) = ctx.getString(when (base) {
    "call" -> R.string.pingup_call_channel_incoming
    "grp" -> R.string.pingup_push_ch_groups
    "status" -> R.string.pingup_push_ch_status
    "other" -> R.string.pingup_push_ch_other
    else -> R.string.pingup_push_ch_messages
  })

  /** App start: channels made here (not from the app's settings) take the app language's names. */
  fun refreshChannelNames(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    for (ch in nm.notificationChannels) {
      val name = when {
        ch.id.endsWith("_default") && CHANNEL_BASES.containsMatchIn(ch.id) -> defaultName(ctx, ch.id.substringBefore('_'))
        ch.id == QUIET_CHANNEL -> ctx.getString(R.string.pingup_push_requests_title)
        ch.id == ONGOING_CHANNEL -> ctx.getString(R.string.pingup_call_channel_ongoing)
        ch.id == CallRinger.QUIET_CHANNEL -> ctx.getString(R.string.pingup_call_channel_ringing)
        else -> null
      } ?: continue
      rename(nm, ch, name)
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
        val ch = NotificationChannel(id, defaultName(ctx, base), NotificationManager.IMPORTANCE_HIGH)
        if (call) ch.setSound(Settings.System.DEFAULT_RINGTONE_URI, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
        // message channels feed the launcher badge
        ch.setShowBadge(true)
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

  fun isLocked(ctx: Context, chatId: String): Boolean {
    val locked = settings(ctx).optJSONArray("locked") ?: return false
    for (i in 0 until locked.length()) if (locked.optString(i) == chatId) return true
    return false
  }

  fun appInForeground(ctx: Context): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    // the incoming-call screen alone isn't the app: pushes still show notifications under it
    return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND && !IncomingCallActivity.showing
  }

  /* ------------------------------ intents ------------------------------ */

  private fun smallIcon(ctx: Context): Int {
    val id = ctx.resources.getIdentifier("notification_icon", "drawable", ctx.packageName)
    return if (id != 0) id else ctx.applicationInfo.icon
  }

  private fun flags() = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

  /** Opens a screen of the app (expo-router deep link), e.g. "chat/<id>", "calls", "chats". */
  private fun openLink(ctx: Context, path: String, req: Int): PendingIntent {
    val i = Intent(Intent.ACTION_VIEW, Uri.parse("vaanio://$path")).setPackage(ctx.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(ctx, req, i, flags())
  }

  /** Launches the app (whichever launcher icon is enabled) with a call action in its extras. */
  private fun launchWithCall(ctx: Context, action: String, call: JSONObject, req: Int): PendingIntent =
    PendingIntent.getActivity(ctx, req, callIntent(ctx, action, call), flags())

  fun callIntent(ctx: Context, action: String, call: JSONObject): Intent =
    (ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: Intent().setPackage(ctx.packageName))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_ACTION, action)
      .putExtra(EXTRA_CALL, call.toString())
      .putExtra(EXTRA_AT, System.currentTimeMillis())

  /** The native incoming-call screen (full-screen intent): shows over the lock screen before React Native starts. */
  private fun callScreen(ctx: Context, call: JSONObject, until: Long): PendingIntent {
    val i = Intent(ctx, IncomingCallActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
      .putExtra(EXTRA_CALL, call.toString())
      .putExtra(IncomingCallActivity.EXTRA_UNTIL, until)
    return PendingIntent.getActivity(ctx, 23, i, flags())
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
  @Synchronized
  fun showChat(ctx: Context, chatId: String, kind: String, group: Boolean, title: String, sender: String, text: String, preview: Boolean, messageId: String? = null) {
    val base = route(ctx, kind, group) ?: return
    // the same message from the push and from the running app: one alert, the app's preview wins
    if (!preview && messageId != null && wasShown(ctx, messageId)) return
    val p = prefs(ctx)
    val stored = try { JSONObject(p.getString(chatKey(chatId), null) ?: "{}") } catch (_: Exception) { JSONObject() }
    val lines = stored.optJSONArray("lines") ?: JSONArray()
    var same = -1
    if (messageId != null) for (i in 0 until lines.length()) if (lines.getJSONObject(i).optString("m") == messageId) same = i
    // already alerted by the push and dismissed or opened since: not again
    if (same < 0 && messageId != null && wasShown(ctx, messageId)) return
    val locked = isLocked(ctx, chatId)
    // launcher badge: +1 per new message (locked chats never count)
    if (kind == "message" && same < 0 && !locked) try { Badge.increment(ctx, chatId) } catch (_: Exception) {}
    val count = stored.optInt("count", 0) + if (same >= 0) 0 else 1
    // a background run that doesn't know a group member's name keeps the push's
    val who = if (sender.isEmpty() && same >= 0) lines.getJSONObject(same).optString("s") else sender
    // a locked chat's text is never kept
    val line = JSONObject().put("s", if (locked) "" else who).put("t", if (locked) "" else text.take(300)).put("p", preview && !locked).put("at", System.currentTimeMillis())
    if (messageId != null) line.put("m", messageId)
    if (same >= 0) line.put("at", lines.getJSONObject(same).optLong("at")) else lines.put(line)
    if (same >= 0) lines.put(same, line)
    while (lines.length() > 7) lines.remove(0)
    if (messageId != null) rememberShown(ctx, messageId)
    val next = JSONObject().put("count", count).put("lines", lines).put("title", title).put("group", group).put("base", base)
    p.edit().putString(chatKey(chatId), next.toString()).apply()
    // only the text of an alert already given changes: no second sound
    postChat(ctx, chatId, next, same >= 0)
  }

  /** Builds and posts a chat's notification from its saved lines. */
  private fun postChat(ctx: Context, chatId: String, stored: JSONObject, quiet: Boolean, failed: Boolean = false) {
    val group = stored.optBoolean("group")
    val title = stored.optString("title").ifEmpty { "Vaanio" }
    val channel = channelId(ctx, stored.optString("base").ifEmpty { if (group) "grp" else "msg" })
    val lines = stored.optJSONArray("lines") ?: JSONArray()
    val count = stored.optInt("count", 1).coerceAtLeast(1)
    val last = if (lines.length() > 0) lines.getJSONObject(lines.length() - 1) else JSONObject()
    val locked = isLocked(ctx, chatId)
    // the badge number: this chat's unread (launchers add up all notifications)
    val unread = if (locked) 0 else Badge.count(ctx, chatId)
    val b = NotificationCompat.Builder(ctx, channel)
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setAutoCancel(true)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setGroup(GROUP_MESSAGES)
      .setNumber(unread)
      .setBadgeIconType(NotificationCompat.BADGE_ICON_SMALL)
      .setWhen(System.currentTimeMillis())
      .setShowWhen(true)
      .setDeleteIntent(broadcast(ctx, NotifyActionReceiver.ACTION_DISMISS_CHAT, mapOf("chatId" to chatId), chatNotifId(chatId)))
      .setOnlyAlertOnce(quiet)

    val newCount = newMessages(ctx, count)
    if (locked) {
      // Chat lock: never who or what, and no reply
      b.setContentTitle("Vaanio")
        .setContentText(newCount)
        .setContentIntent(openLink(ctx, "chats", chatNotifId(chatId)))
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
    } else {
      b.setContentIntent(openLink(ctx, "chat/$chatId", chatNotifId(chatId)))
      // WhatsApp-style: Reply right here (sent end-to-end encrypted by a background run, ReplyReceiver), Mark as read
      b.addAction(ReplyReceiver.action(ctx, chatId, chatNotifId(chatId) + 1, smallIcon(ctx)))
      b.addAction(0, ctx.getString(R.string.pingup_push_mark_read), broadcast(ctx, NotifyActionReceiver.ACTION_MARK_READ, mapOf("chatId" to chatId), chatNotifId(chatId) + 2))
      var anyPreview = false
      for (i in 0 until lines.length()) if (lines.getJSONObject(i).optBoolean("p")) anyPreview = true
      if (anyPreview) {
        val me = Person.Builder().setName(ctx.getString(R.string.pingup_push_you)).build()
        val style = NotificationCompat.MessagingStyle(me).setGroupConversation(group)
        if (group) style.setConversationTitle(title)
        for (i in 0 until lines.length()) {
          val l = lines.getJSONObject(i)
          // my reply from the notification (null person = me)
          if (l.optBoolean("me")) style.addMessage(l.optString("t"), l.optLong("at"), null as Person?)
          else style.addMessage(l.optString("t"), l.optLong("at"), Person.Builder().setName(l.optString("s").ifEmpty { title }).build())
        }
        if (failed) style.addMessage(ctx.getString(R.string.pingup_push_reply_failed), System.currentTimeMillis(), null as Person?)
        b.setStyle(style)
        b.setContentTitle(title).setContentText(last.optString("t"))
      } else {
        val body = if (count == 1) last.optString("t") else newCount
        b.setContentTitle(title).setContentText(body)
      }
      b.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(
          NotificationCompat.Builder(ctx, channel).setSmallIcon(smallIcon(ctx)).setColor(ACCENT)
            .setContentTitle("Vaanio").setContentText(newCount).setNumber(unread).build()
        )
    }
    val n = b.build()
    Badge.applyMiui(n, unread)
    notify(ctx, "chat", chatNotifId(chatId), n)
    summary(ctx, channel)
  }

  /** A reply typed into the notification: shown at once as "You: …" (this also ends Android's spinner), quietly. */
  @Synchronized
  fun showMyReply(ctx: Context, chatId: String, text: String, replyId: String? = null) {
    val p = prefs(ctx)
    val stored = try { JSONObject(p.getString(chatKey(chatId), null) ?: return) } catch (_: Exception) { return }
    val lines = stored.optJSONArray("lines") ?: JSONArray()
    val mine = JSONObject().put("me", true).put("t", text.take(300)).put("p", true).put("at", System.currentTimeMillis())
    if (replyId != null) mine.put("r", replyId)
    lines.put(mine)
    while (lines.length() > 7) lines.remove(0)
    stored.put("lines", lines)
    p.edit().putString(chatKey(chatId), stored.toString()).apply()
    postChat(ctx, chatId, stored, true)
  }

  /** A notification reply settled (result: sent / queued / failed; replyId null = all of the chat's still sending).
   *  Sent with nothing else waiting → the notification goes (read now, like WhatsApp); queued → it goes out from
   *  the message database, no "not sent"; failed → "Not sent" stays with the texts that didn't go. */
  @Synchronized
  fun replyDone(ctx: Context, chatId: String, replyId: String?, result: String) {
    val ids = if (replyId != null) listOf(replyId)
      else ReplyDrafts.forChat(ctx, chatId).filter { it.second.optString("st") == ReplyDrafts.SENDING }.map { it.first }
    var changed = false
    for (id in ids) {
      if (result == "failed") changed = ReplyDrafts.markFailed(ctx, id) || changed
      else { ReplyDrafts.remove(ctx, id); changed = true }
    }
    // settled already (a late timeout after JavaScript answered): nothing to show
    if (!changed && replyId != null) return
    val left = ReplyDrafts.forChat(ctx, chatId)
    val failed = left.any { it.second.optString("st") == ReplyDrafts.FAILED }
    if (result == "sent" && left.isEmpty()) return cancelChat(ctx, chatId)
    val p = prefs(ctx)
    val stored = try { JSONObject(p.getString(chatKey(chatId), null) ?: return) } catch (_: Exception) { return }
    if (result == "sent") {
      // its "You: …" line goes; the replies still waiting keep theirs
      val lines = stored.optJSONArray("lines") ?: JSONArray()
      val keep = JSONArray()
      for (i in 0 until lines.length()) lines.getJSONObject(i).let { if (!(it.optBoolean("me") && it.optString("r") in ids)) keep.put(it) }
      stored.put("lines", keep)
      p.edit().putString(chatKey(chatId), stored.toString()).apply()
    } else if (!failed) return
    postChat(ctx, chatId, stored, true, failed = failed)
  }

  /** A message edited (text) or deleted for everyone / disappeared (null): its line changes or goes, quietly. When
   *  no message line is left the notification goes too. A locked chat never keeps text. */
  @Synchronized
  fun updateChatLines(ctx: Context, chatId: String, messageIds: List<String>, text: String?) {
    val p = prefs(ctx)
    val stored = try { JSONObject(p.getString(chatKey(chatId), null) ?: return) } catch (_: Exception) { return }
    val lines = stored.optJSONArray("lines") ?: return
    val locked = isLocked(ctx, chatId)
    val next = JSONArray()
    var removed = 0
    var edited = false
    for (i in 0 until lines.length()) {
      val l = lines.getJSONObject(i)
      val hit = !l.optBoolean("me") && l.optString("m").let { it.isNotEmpty() && it in messageIds }
      when {
        !hit -> next.put(l)
        text == null -> removed++
        locked -> next.put(l)
        else -> { next.put(l.put("t", text.take(300)).put("p", true)); edited = true }
      }
    }
    if (removed == 0 && !edited) return
    val count = stored.optInt("count", 1) - removed
    repeat(removed) { try { Badge.decrement(ctx, chatId) } catch (_: Exception) {} }
    var others = false
    for (i in 0 until next.length()) if (!next.getJSONObject(i).optBoolean("me")) others = true
    if (count <= 0 || !others) {
      NotificationManagerCompat.from(ctx).cancel("chat", chatNotifId(chatId))
      return forgetChat(ctx, chatId)
    }
    stored.put("count", count).put("lines", next)
    p.edit().putString(chatKey(chatId), stored.toString()).apply()
    postChat(ctx, chatId, stored, true)
  }

  /** Android shows a spinner on Reply until the notification is posted again (an empty reply, say). */
  @Synchronized
  fun repostChat(ctx: Context, chatId: String) {
    val stored = try { JSONObject(prefs(ctx).getString(chatKey(chatId), null) ?: return) } catch (_: Exception) { return }
    postChat(ctx, chatId, stored, true)
  }

  private const val K_SHOWN = "shownMessages"
  private fun wasShown(ctx: Context, id: String): Boolean {
    val list = try { JSONArray(prefs(ctx).getString(K_SHOWN, "[]")) } catch (_: Exception) { JSONArray() }
    for (i in 0 until list.length()) if (list.optString(i) == id) return true
    return false
  }
  private fun rememberShown(ctx: Context, id: String) {
    val p = prefs(ctx)
    val list = try { JSONArray(p.getString(K_SHOWN, "[]")) } catch (_: Exception) { JSONArray() }
    for (i in 0 until list.length()) if (list.optString(i) == id) return
    list.put(id)
    while (list.length() > 300) list.remove(0)
    p.edit().putString(K_SHOWN, list.toString()).apply()
  }

  private fun newMessages(ctx: Context, count: Int) = ctx.resources.getQuantityString(R.plurals.pingup_push_new_messages, count, count)

  /** Bundles several chats under one "Vaanio" header (silent: each chat already alerted). */
  private fun summary(ctx: Context, channel: String) {
    val p = prefs(ctx)
    val chats = p.all.keys.count { it.startsWith(K_CHAT) }
    if (chats < 2) return
    val total = p.all.filterKeys { it.startsWith(K_CHAT) }.values.sumOf { v -> try { JSONObject(v as String).optInt("count", 1) } catch (_: Exception) { 1 } }
    val line = ctx.getString(R.string.pingup_push_summary, total, chats)
    val n = NotificationCompat.Builder(ctx, channel)
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle("Vaanio")
      .setContentText(line)
      .setStyle(NotificationCompat.InboxStyle().setSummaryText(line))
      .setGroup(GROUP_MESSAGES)
      .setGroupSummary(true)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setAutoCancel(true)
      .setContentIntent(openLink(ctx, "chats", SUMMARY_ID))
      .setNumber(0)
      .build()
    // the chats under it carry the counts: the header adds nothing to the badge
    Badge.applyMiui(n, 0)
    notify(ctx, "summary", SUMMARY_ID, n)
  }

  fun forgetChat(ctx: Context, chatId: String) {
    prefs(ctx).edit().remove(chatKey(chatId)).apply()
    if (prefs(ctx).all.keys.none { it.startsWith(K_CHAT) }) NotificationManagerCompat.from(ctx).cancel("summary", SUMMARY_ID)
  }

  /** Read (opened, Mark as read, replied): its notification and badge count go. */
  fun cancelChat(ctx: Context, chatId: String) {
    try { Badge.clear(ctx, chatId) } catch (_: Exception) {}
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
  internal fun declineUrl(ctx: Context, call: JSONObject): String {
    call.optString("declineUrl").let { if (it.isNotEmpty()) return it }
    val api = settings(ctx).optString("apiUrl").trimEnd('/')
    val id = Uri.encode(call.optString("callId"))
    if (api.isEmpty() || id.isEmpty() || call.optString("token").isEmpty()) return ""
    return if (call.optBoolean("group")) "$api/api/v1/group-calls/$id/decline-from-push" else "$api/api/v1/calls/$id/decline-from-push"
  }

  private const val SAME_ALERT_MS = 15_000L
  private val simpleAt = HashMap<String, Long>()

  /** when the ringing notification was posted (Android lists it a moment later) */
  private var ringPostedAt = 0L

  /** this call's notification is up and ringing (the saved id alone can be left over from a killed app) */
  private fun isRinging(ctx: Context, callId: String): Boolean {
    if (prefs(ctx).getString("ringing", null) != callId) return false
    if (ringPostedAt > 0 && SystemClock.elapsedRealtime() - ringPostedAt < 3_000) return true
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    // no tag: the same key as CallRinger's foreground notification ("call" tag from older versions)
    return try { nm.activeNotifications.any { (it.tag == null || it.tag == "call") && it.id == CALL_ID } } catch (_: Exception) { false }
  }

  /** Incoming call: rings over the lock screen until answered, declined, cancelled or `timeoutMs` passes.
   *  call = { callId, chatId, media, callerId, name, token?, declineUrl?, group?, caller? }. true: it rings now. */
  @Synchronized
  fun showCall(ctx: Context, call: JSONObject, timeoutMs: Long): Boolean {
    val callId = call.optString("callId")
    // already over: the hang-up push can overtake the ring push
    if (callId.isEmpty()) return false
    // answered or declined already; asked again into a group call, it rings again
    if (!call.optBoolean("again") && (wasMissed(ctx, callId) || isOver(ctx, callId))) return false
    // the push and the running app both show this call; posting it again would make Android stop the ringtone
    if (isRinging(ctx, callId)) { CallRinger.resume(callId); return false }
    // call waiting: never a ring or the full-screen screen over my Vaanio call; the open app's sheet beeps itself
    val waiting = waitingAlert(CallAudio.inCall && CallEvents.jsAlive, appInForeground(ctx))
    if (waiting == "none") return false
    val loud = callChannel(ctx)
    val name = call.optString("name").ifEmpty { "Vaanio" }
    val video = call.optString("media") == "video"
    val group = call.optBoolean("group")
    val callerName = call.optString("caller")
    // the server's deadline may leave only a moment
    val ring = timeoutMs.coerceIn(1_000, 120_000)
    // in the app's language (string resources); the push's English body is never shown
    val kind = ctx.getString(when {
      !group -> if (video) R.string.pingup_call_incoming_video else R.string.pingup_call_incoming_voice
      else -> if (video) R.string.pingup_call_incoming_group_video else R.string.pingup_call_incoming_group_voice
    })
    val plain = if (group && callerName.isNotEmpty() && callerName != name) "$callerName · $kind" else kind
    // a phone / WhatsApp call is on: answering puts it on hold (Telecom)
    val text = if (CallTelecom.otherCallActive(ctx)) "$plain · ${ctx.getString(R.string.pingup_telecom_holds_other)}" else plain
    // a saved contact's number: Do Not Disturb exceptions ("calls from contacts") can apply
    val tel = callerUri(ctx, call.optString("callerId"))
    val caller = Person.Builder().setName(name).setImportant(true).apply { if (tel != null) setUri(tel.toString()) }.build()
    val open = launchWithCall(ctx, "open", call, 20)
    val answer = launchWithCall(ctx, "answer", call, 21)
    val decline = broadcast(ctx, NotifyActionReceiver.ACTION_DECLINE, mapOf("callId" to callId, "url" to declineUrl(ctx, call), "token" to call.optString("token")), 22)

    val screen = callScreen(ctx, call, System.currentTimeMillis() + ring)

    fun build(channel: String, fullScreen: Boolean = true): Notification {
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
        .setTimeoutAfter(ring)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .addPerson(caller)
      // Android 14+ without the full-screen permission: a heads-up that still rings
      if (fullScreen) b.setFullScreenIntent(screen, true)
      // CallStyle needs a full-screen intent or a foreground service (Android 12+)
      // below Android 12 the compat CallStyle swaps our "Incoming video call" for a plain "Incoming call"
      if (!fullScreen || Build.VERSION.SDK_INT < 31) return b.addAction(0, ctx.getString(R.string.pingup_call_decline), decline).addAction(0, ctx.getString(R.string.pingup_call_answer), answer).build()
      return try {
        b.setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer).setIsVideo(video)).build()
      } catch (_: Exception) {
        b.setStyle(null)
          .addAction(0, ctx.getString(R.string.pingup_call_decline), decline)
          .addAction(0, ctx.getString(R.string.pingup_call_answer), answer)
          .build()
      }
    }

    // another call took over the one call notification: its ring stops now, or no later stop would match it
    val before = prefs(ctx).getString("ringing", null)
    if (before != null && before != callId) CallRinger.stop(null)
    // before anything is shown: the incoming-call screen checks it
    prefs(ctx).edit().putString("ringing", callId).apply()
    ringPostedAt = SystemClock.elapsedRealtime()
    // CallRinger rings (MIUI and others mute channel sounds); its notification goes on the quiet channel, so
    // nothing rings twice. During another call, or if it can't ring, the channel rings as before (insistent).
    var n: Notification? = null
    val quiet = CallRinger.quietChannel(ctx)
    if (waiting == "quiet") {
      // a small heads-up during my call: no insistent ring, no full-screen screen
      n = build(quiet ?: loud, fullScreen = false)
    } else if (quiet != null) {
      if (CallRinger.appRings) {
        // the open app rings it; leaving the app hands the ring to CallRinger (resume)
        val plan = RingPlan.of(ctx, loud, tel)
        val q = build(quiet)
        if (!plan.rings || !CallRinger.start(ctx, callId, q, plan, ring)) CallRinger.hold(ctx, callId, plan, ring)
        n = q
      } else if (!CallTelecom.otherCallActive(ctx)) {
        val plan = RingPlan.of(ctx, loud, tel)
        if (plan.rings) {
          val q = build(quiet)
          if (CallRinger.start(ctx, callId, q, plan, ring) || CallRinger.ringDirect(ctx, callId, plan, ring)) n = q
        }
      }
    }
    val shown = n ?: build(loud).also { it.flags = it.flags or Notification.FLAG_INSISTENT }
    notify(ctx, null, CALL_ID, shown)
    CallTelecom.ringing(ctx, call, ring)
    return true
  }

  /** The call channel the user's call settings route to. */
  fun callChannel(ctx: Context): String = channelId(ctx, route(ctx, "call", false) ?: "call")

  /** Same rule as ringRulesCore.ts waitingAlert: "ring", "quiet" (heads-up only) or "none" (the open app shows it). */
  fun waitingAlert(pingUpInCall: Boolean, appForeground: Boolean): String = when {
    !pingUpInCall -> "ring"
    appForeground -> "none"
    else -> "quiet"
  }

  /** My saved contacts' numbers, written by the app from the phone's own address book (never sent anywhere). */
  fun setCallerNumbers(ctx: Context, json: String) {
    prefs(ctx).edit().putString(K_CALLER_TEL, json).apply()
  }

  fun setSavedNames(ctx: Context, json: String) {
    prefs(ctx).edit().putString(K_SAVED_NAMES, json).apply()
  }

  /** The name this person is saved under in the phone's contacts (what the app shows), else null. */
  fun savedName(ctx: Context, userId: String?): String? {
    if (userId.isNullOrEmpty()) return null
    val n = try { JSONObject(prefs(ctx).getString(K_SAVED_NAMES, null) ?: return null).optString(userId) } catch (_: Exception) { return null }
    return n.trim().takeIf { it.isNotEmpty() }
  }

  /** tel: uri of a caller who is a saved contact, else null. */
  fun callerUri(ctx: Context, callerId: String?): Uri? {
    if (callerId.isNullOrEmpty()) return null
    val tel = try { JSONObject(prefs(ctx).getString(K_CALLER_TEL, null) ?: return null).optString(callerId) } catch (_: Exception) { return null }
    return if (TEL.matches(tel)) Uri.parse("tel:$tel") else null
  }

  /** A call-notification tap counts once: never from Recents, never an old one replayed (MIUI restores extras
   *  after the process dies). Same rules as ringRulesCore.ts callActionStale. */
  @Synchronized
  fun claimCallAction(ctx: Context, intent: Intent, callId: String): Boolean {
    val fromHistory = (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    val at = intent.getLongExtra(EXTRA_AT, 0L)
    val now = System.currentTimeMillis()
    val seen = try { JSONObject(prefs(ctx).getString(K_CALL_TAPS, "{}") ?: "{}") } catch (_: Exception) { JSONObject() }
    if (CallActionGuard.stale(callId, at, now, fromHistory, seen)) return false
    val kept = JSONObject()
    for (k in seen.keys()) if (now - seen.optLong(k) in 0 until CallActionGuard.SEEN_TTL_MS) kept.put(k, seen.optLong(k))
    prefs(ctx).edit().putString(K_CALL_TAPS, kept.put(CallActionGuard.key(callId, at), now).toString()).apply()
    return true
  }

  /** Answered from a headset / watch / car with Vaanio closed: open it. Android 10+ blocks starts from the
   *  background, so a "Tap to join" alert (full-screen on a locked phone) stays until it opens. */
  fun openToAnswer(ctx: Context, call: JSONObject) {
    val pi = launchWithCall(ctx, "answer", call, 24)
    if (!appInForeground(ctx)) showJoin(ctx, call, pi)
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        @Suppress("DEPRECATION")
        val o = ActivityOptions.makeBasic().setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
        pi.send(ctx, 0, null, null, null, null, o.toBundle())
      } else {
        pi.send()
      }
    } catch (_: Exception) {
      // the alert opens it
    }
  }

  private const val JOIN_TAG = "join"

  private fun showJoin(ctx: Context, call: JSONObject, open: PendingIntent) {
    val channel = CallRinger.quietChannel(ctx) ?: callChannel(ctx)
    val n = NotificationCompat.Builder(ctx, channel)
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(call.optString("name").ifEmpty { "Vaanio" })
      .setContentText(ctx.getString(R.string.pingup_call_tap_to_join))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setSilent(true)
      .setAutoCancel(true)
      .setContentIntent(open)
      .setFullScreenIntent(open, true)
      .setTimeoutAfter(60_000)
      .build()
    notify(ctx, JOIN_TAG, CALL_ID, n)
  }

  /** Silence unknown callers while Vaanio is closed: { on, contacts: [userId] } written by the app.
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

  /** The full-screen call screen is up: the call notification moves to the low ongoing channel, so no pop-up
   *  shows over it (Samsung shows one once the screen wakes). Only the quiet one: CallRinger rings, not the channel. */
  fun hushCall(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
      val sbn = nm.activeNotifications.firstOrNull { it.id == CALL_ID && (it.tag == null || it.tag == "call") } ?: return
      val n = sbn.notification
      if (n.channelId != CallRinger.QUIET_CHANNEL) return
      if (nm.getNotificationChannel(ONGOING_CHANNEL) == null) {
        nm.createNotificationChannel(NotificationChannel(ONGOING_CHANNEL, ctx.getString(R.string.pingup_call_channel_ongoing), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
      }
      val calm = Notification.Builder.recoverBuilder(ctx, n).setChannelId(ONGOING_CHANNEL).setOnlyAlertOnce(true).build()
      nm.notify(sbn.tag, CALL_ID, calm)
    } catch (_: Exception) {
      // the pop-up stays: still answerable
    }
  }

  /** closeScreen = false: Answer on the incoming-call screen (it stays until the app is up). */
  @Synchronized
  fun cancelCall(ctx: Context, callId: String?, closeScreen: Boolean = true) {
    val ringing = prefs(ctx).getString("ringing", null)
    if (callId != null && ringing != null && ringing != callId) return
    prefs(ctx).edit().remove("ringing").apply()
    ringPostedAt = 0
    // the ringtone stops at once; a foreground notification goes with its service
    CallRinger.stop(callId)
    val nm = NotificationManagerCompat.from(ctx)
    nm.cancel(CALL_ID)
    nm.cancel("call", CALL_ID)
    nm.cancel(JOIN_TAG, CALL_ID)
    if (closeScreen) IncomingCallActivity.dismiss(callId)
  }

  /** Answered, declined or over: stops ringing, and an alert for it that arrives late is ignored. */
  @Synchronized
  fun callOver(ctx: Context, callId: String?, closeScreen: Boolean = true) {
    if (!callId.isNullOrEmpty()) {
      val now = System.currentTimeMillis()
      val old = overCalls(ctx)
      val kept = JSONObject()
      for (k in old.keys()) if (now - old.optLong(k) in 0..OVER_MS) kept.put(k, old.optLong(k))
      prefs(ctx).edit().putString(K_OVER, kept.put(callId, now).toString()).apply()
    }
    cancelCall(ctx, callId, closeScreen)
  }

  private fun overCalls(ctx: Context): JSONObject =
    try { JSONObject(prefs(ctx).getString(K_OVER, "{}") ?: "{}") } catch (_: Exception) { JSONObject() }

  private fun isOver(ctx: Context, callId: String): Boolean {
    val at = overCalls(ctx).optLong(callId)
    return at > 0 && System.currentTimeMillis() - at in 0..OVER_MS
  }

  private fun wasMissed(ctx: Context, callId: String): Boolean {
    val seen = try { JSONArray(prefs(ctx).getString(K_MISSED_IDS, "[]")) } catch (_: Exception) { JSONArray() }
    for (i in 0 until seen.length()) if (seen.optString(i) == callId) return true
    return false
  }

  /** callId: the push and the running app may both report the same missed call; it is listed once. */
  @Synchronized
  fun showMissedCall(ctx: Context, name: String, media: String, group: Boolean = false, callId: String? = null) {
    val p = prefs(ctx)
    if (!callId.isNullOrEmpty()) {
      if (wasMissed(ctx, callId)) return
      val seen = try { JSONArray(p.getString(K_MISSED_IDS, "[]")) } catch (_: Exception) { JSONArray() }
      seen.put(callId)
      while (seen.length() > 50) seen.remove(0)
      p.edit().putString(K_MISSED_IDS, seen.toString()).apply()
    }
    val missed = try { JSONArray(p.getString("missed", "[]")) } catch (_: Exception) { JSONArray() }
    missed.put(JSONObject().put("n", name).put("m", media).put("at", System.currentTimeMillis()))
    while (missed.length() > 20) missed.remove(0)
    p.edit().putString("missed", missed.toString()).apply()
    val count = missed.length()
    val video = media == "video"
    val text = if (count == 1) {
      ctx.getString(if (group) (if (video) R.string.pingup_call_missed_group_video else R.string.pingup_call_missed_group_voice) else if (video) R.string.pingup_call_missed_video else R.string.pingup_call_missed_voice)
    } else ctx.getString(R.string.pingup_call_missed_many, count)
    val n = NotificationCompat.Builder(ctx, channelId(ctx, "other"))
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(if (count == 1) name else "Vaanio")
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
  @Synchronized
  fun showSimple(ctx: Context, kind: String, title: String, text: String, link: String, tag: String) {
    val base = route(ctx, kind, false) ?: return
    // the push and the running app both report it: the second one replaces the first without a sound
    val now = SystemClock.elapsedRealtime()
    simpleAt.values.removeAll { now - it > SAME_ALERT_MS }
    val again = simpleAt.put("$tag|$title", now) != null
    val n = NotificationCompat.Builder(ctx, channelId(ctx, base))
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(title)
      .setContentText(text)
      .setAutoCancel(true)
      .setOnlyAlertOnce(again)
      .setCategory(if (kind == "group_call") NotificationCompat.CATEGORY_CALL else NotificationCompat.CATEGORY_SOCIAL)
      .setContentIntent(openLink(ctx, link, tag.hashCode() and 0xffff))
      .build()
    notify(ctx, tag, tag.hashCode(), n)
  }

  /** No sound, vibration or pop-up (message requests); its own low channel, not one the app syncs. */
  fun showQuiet(ctx: Context, title: String, text: String, link: String, tag: String) {
    val id = QUIET_CHANNEL
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = ctx.getSystemService(NotificationManager::class.java)
      if (nm?.getNotificationChannel(id) == null) nm?.createNotificationChannel(NotificationChannel(id, ctx.getString(R.string.pingup_push_requests_title), NotificationManager.IMPORTANCE_LOW))
    }
    val n = NotificationCompat.Builder(ctx, id)
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(title)
      .setContentText(text)
      .setSilent(true)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setCategory(NotificationCompat.CATEGORY_SOCIAL)
      .setContentIntent(openLink(ctx, link, tag.hashCode() and 0xffff))
      .build()
    notify(ctx, tag, tag.hashCode(), n)
  }

  /** A scheduled message the server couldn't send. A locked chat never shows its name or opens its list. */
  fun showScheduledFailed(ctx: Context, chatId: String?, chatName: String?) {
    val id = chatId?.takeIf { SAFE_ID.matches(it) }
    val locked = id != null && isLocked(ctx, id)
    val name = chatName?.trim()?.take(80)?.takeIf { it.isNotEmpty() && !locked }
    val title = ctx.getString(R.string.pingup_push_sched_failed_title)
    val generic = ctx.getString(R.string.pingup_push_sched_failed_body)
    val text = if (name != null) ctx.getString(R.string.pingup_push_sched_failed_to, name) else generic
    val channel = channelId(ctx, "other")
    val n = NotificationCompat.Builder(ctx, channel)
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setAutoCancel(true)
      .setCategory(NotificationCompat.CATEGORY_ERROR)
      .setContentIntent(openLink(ctx, if (id != null && !locked) "scheduled/$id" else "chats", SCHEDULED_ID))
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(NotificationCompat.Builder(ctx, channel).setSmallIcon(smallIcon(ctx)).setColor(ACCENT).setContentTitle(title).setContentText(generic).build())
      .build()
    notify(ctx, "scheduled:${id ?: "-"}", SCHEDULED_ID, n)
  }

  /** A scheduled status that could no longer be posted: opens the scheduled statuses. */
  fun showStatusScheduleFailed(ctx: Context) {
    val text = ctx.getString(R.string.pingup_push_status_failed_body)
    val n = NotificationCompat.Builder(ctx, channelId(ctx, "other"))
      .setSmallIcon(smallIcon(ctx))
      .setColor(ACCENT)
      .setContentTitle(ctx.getString(R.string.pingup_push_status_failed_title))
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setAutoCancel(true)
      .setCategory(NotificationCompat.CATEGORY_ERROR)
      .setContentIntent(openLink(ctx, "status-scheduled", STATUS_SCHEDULE_ID))
      .build()
    notify(ctx, "status-scheduled", STATUS_SCHEDULE_ID, n)
  }
}

/** Which call-notification taps count (see Notifier.claimCallAction). Same rules as ringRulesCore.ts. */
internal object CallActionGuard {
  const val MAX_AGE_MS = 3 * 60_000L
  const val SEEN_TTL_MS = 30 * 60_000L

  /** one tap = this call's notification made at `at` (a group call asked again is a new one) */
  fun key(callId: String, at: Long) = if (at > 0) "$callId@$at" else callId

  fun stale(callId: String, at: Long, now: Long, fromHistory: Boolean, seen: JSONObject): Boolean {
    if (fromHistory || callId.isEmpty()) return true
    if (at > 0 && (now - at > MAX_AGE_MS || at - now > 60_000)) return true
    val k = key(callId, at)
    if (!seen.has(k)) return false
    val t = seen.optLong(k)
    return now - t >= 0 && now - t < SEEN_TTL_MS
  }
}
