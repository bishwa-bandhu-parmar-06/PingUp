package app.pingup.notify

import android.app.Activity
import android.app.NotificationManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.MediaStore
import android.provider.Settings
import android.telephony.TelephonyManager
import android.view.WindowManager
import androidx.core.os.bundleOf
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

/** Phone makers' auto-start screens (Xiaomi, Oppo/Realme, Vivo/iQOO, OnePlus, Huawei/Honor, Asus). */
private val AUTOSTART_SCREENS = listOf(
  "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
  "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
  "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
  "com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity",
  "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
  "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity",
  "com.oneplus.security" to "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity",
  "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
  "com.huawei.systemmanager" to "com.huawei.systemmanager.optimize.process.ProtectActivity",
  "com.hihonor.systemmanager" to "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
  "com.asus.mobilemanager" to "com.asus.mobilemanager.autostart.AutoStartActivity",
)

/** Samsung's Battery screen (Background usage limits › Never sleeping apps), newer then older One UI. */
private val SAMSUNG_BATTERY_SCREENS = listOf(
  "com.samsung.android.lool" to "com.samsung.android.sm.battery.ui.BatteryActivity",
  "com.samsung.android.lool" to "com.samsung.android.sm.ui.battery.BatteryActivity",
  "com.samsung.android.sm" to "com.samsung.android.sm.ui.battery.BatteryActivity",
)

/** MIUI / HyperOS "Other permissions" for one app (newer, then older class). */
private val MIUI_PERMISSION_SCREENS = listOf(
  "com.miui.permcenter.permissions.PermissionsEditorActivity",
  "com.miui.permcenter.permissions.AppPermissionsEditorActivity",
)

/** Native side of Settings › Notifications: channels, tone picker, previews and call notifications. */
class PingUpNotifyModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("NO_CONTEXT", "No Android context", null)

  private var pickPromise: Promise? = null
  private var pickRingtone = false
  private var playing: Ringtone? = null
  /** the looping ringtone of the older in-app ring (MediaPlayer: loops before Android 9 too) */
  private var looping: MediaPlayer? = null
  /** only this module's own vibration is cancelled (never CallRinger's) */
  private var buzzing: Vibrator? = null
  private val pickRequest = 7311
  private var play: PlayUpdates? = null
  private fun playUpdates() = play ?: PlayUpdates(context) { sendEvent("onPlayUpdateState", bundleOf(*it.toList().toTypedArray())) }.also { play = it }

  private fun defaultUri(ringtone: Boolean): Uri = if (ringtone) Settings.System.DEFAULT_RINGTONE_URI else Settings.System.DEFAULT_NOTIFICATION_URI
  private fun toUri(uri: String, ringtone: Boolean): Uri? = when (uri) {
    "none", "" -> null
    "default" -> defaultUri(ringtone)
    else -> Uri.parse(uri)
  }

  private fun title(uri: Uri?): String = try {
    if (uri == null) "None" else RingtoneManager.getRingtone(context, uri)?.getTitle(context) ?: "Tone"
  } catch (_: Exception) {
    "Tone"
  }

  /** A call notification's button opened the app: show over the lock screen, report it once. */
  private fun takeCallAction(activity: Activity?, intent: Intent?, emit: Boolean): Map<String, Any?>? {
    val action = intent?.getStringExtra(Notifier.EXTRA_ACTION) ?: return null
    val call = intent.getStringExtra(Notifier.EXTRA_CALL) ?: return null
    intent.removeExtra(Notifier.EXTRA_ACTION)
    intent.removeExtra(Notifier.EXTRA_CALL)
    val j = try { JSONObject(call) } catch (_: Exception) { JSONObject() }
    val callId = j.optString("callId")
    // reopened from Recents, or an old tap replayed after the process died: never answers or silences a call now
    if (!Notifier.claimCallAction(context, intent, callId)) return null
    activity?.let { CallWindow.open(it, action == "answer") }
    Notifier.cancelCall(context, callId)
    val out = mapOf("action" to action, "callId" to j.optString("callId"), "chatId" to j.optString("chatId"), "media" to j.optString("media"), "callerId" to j.optString("callerId"), "group" to j.optBoolean("group"))
    if (emit) sendEvent("onCallAction", bundleOf(*out.toList().toTypedArray()))
    return out
  }

  private fun stopSound() {
    playing?.stop()
    playing = null
    looping?.let { p -> try { p.stop() } catch (_: Exception) {}; try { p.release() } catch (_: Exception) {} }
    looping = null
  }

  /** The in-app ring stops: its sound, its own vibration, and the Bell it rang on (CallRinger may ring again). */
  private fun stopAppRing() {
    stopSound()
    try { buzzing?.cancel() } catch (_: Exception) {}
    buzzing = null
    CallRinger.appRinging(false)
  }

  private fun applySecure(a: Activity, on: Boolean) {
    a.runOnUiThread {
      if (on) a.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      else a.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PingUpNotify")
    Events("onCallAction", "onPlayUpdateState", "onTelecom", "onCallFocus", OngoingCallReceiver.EVENT)

    OnCreate {
      appContext.reactContext?.let { CrashLog.install(it) }
      CallEvents.sink = { name, data -> sendEvent(name, data) }
      // channel names follow the app language (it may have changed since they were made)
      appContext.reactContext?.let { try { Notifier.refreshChannelNames(it) } catch (_: Exception) {} }
    }
    /** Why Vaanio stopped since the last call: JSON for the diagnostics log. */
    Function("takeCrashes") { CrashLog.take(context) }

    /** Settings › Notifications changed (or the app started): save + rebuild channels. */
    Function("sync") { json: String -> Notifier.sync(context, json) }

    /** From the running app (it decrypted the message, so it can show the real preview). */
    Function("showChat") { chatId: String, kind: String, group: Boolean, title: String, sender: String, text: String, messageId: String? ->
      Notifier.showChat(context, chatId, kind, group, title, sender, text, true, messageId)
    }
    Function("showSimple") { kind: String, title: String, text: String, link: String, tag: String ->
      Notifier.showSimple(context, kind, title, text, link, tag)
    }
    Function("showMissedCall") { name: String, media: String, callId: String? -> Notifier.showMissedCall(context, name, media, false, callId) }
    Function("showCall") { json: String, timeoutMs: Double -> Notifier.showCall(context, JSONObject(json), timeoutMs.toLong()); Unit }
    Function("callOver") { callId: String -> Notifier.callOver(context, callId) }
    Function("cancelCall") { callId: String? -> Notifier.cancelCall(context, callId) }
    /** Silence unknown callers for call pushes while Vaanio is closed: { on, contacts: [userId] }. */
    Function("setCallSilence") { json: String -> Notifier.setSilence(context, json) }
    /** Call ids silenced from a push (JSON array), so Calls can label them. */
    Function("silencedCalls") { Notifier.silencedCalls(context) }

    // Ongoing-call foreground service: keeps the mic (and camera) alive while Vaanio is in the background
    // on Android 14+, and shows the "Ongoing call" notification.
    Function("startCallService") { title: String, video: Boolean, muted: Boolean -> PingUpCallService.start(context, title, video, muted) }
    Function("stopCallService") { PingUpCallService.stop() }

    /** Call audio: "speaker", "auto" (speaker unless a headset is connected), "earpiece" (a headset wins) or
     *  "off" once no call is left. */
    Function("setCallAudio") { route: String -> CallAudio.set(context, route) }
    /** Android Telecom (CallTelecom): the Vaanio call's state as JSON; whether Telecom runs it; another call is on. */
    Function("telecomUpdate") { json: String -> CallTelecom.update(context, json) }
    Function("telecomManaged") { CallTelecom.managed() }
    Function("telecomOwnsFocus") { CallTelecom.ownsFocus() }
    Function("telecomOtherCall") { CallTelecom.otherCallActive(context) }
    /** held / resumed because of another app's call: its audio is released meanwhile (CallFocus) */
    Function("setCallFocusHeld") { held: Boolean -> CallFocus.setHeld(context, held) }
    Function("cancelChat") { chatId: String -> Notifier.cancelChat(context, chatId) }
    Function("cancelMissedCalls") { Notifier.cancelMissedCalls(context) }
    Function("cancelAll") { Notifier.cancelAll(context) }
    /** chats marked read from a notification's "Mark as read" while the app wasn't looking (read once) */
    Function("consumePendingReads") { Notifier.consumePendingReads(context) }
    /** Chat lock as notifications follow it (the background run never shows a locked chat's text) */
    Function("isChatLocked") { chatId: String -> Notifier.isLocked(context, chatId) }
    /** launcher badge: the app's unread counts per chat, and chats that never badge */
    Function("setBadgeCounts") { json: String -> Badge.replace(context, json) }
    /** a notification reply went out (the notification goes) or couldn't (it says so); older JavaScript */
    Function("replyDone") { chatId: String, sent: Boolean -> Notifier.replyDone(context, chatId, null, if (sent) "sent" else "failed") }
    /** one notification reply settled: "sent", "queued" (goes out from the message database) or "failed" */
    Function("replyResult") { chatId: String, replyId: String, result: String ->
      if (result == "sent" || result == "queued" || result == "failed") Notifier.replyDone(context, chatId, replyId, result)
    }
    /** messages edited (text) or deleted / disappeared (null): their notification lines change or go */
    Function("updateChatLines") { chatId: String, messageIds: List<String>, text: String? -> Notifier.updateChatLines(context, chatId, messageIds, text) }
    /** a notification reply that couldn't be sent: the chat screen puts it in its message box (read once) */
    Function("consumeReplyDraft") { chatId: String -> ReplyDrafts.take(context, chatId) }
    /** the background run got through (a run without this counts as failed: see Caps.headlessAllowed) */
    Function("bgTaskDone") { MessageTask.done(context) }

    /** App lock: FLAG_SECURE on the window (no screenshots, blank in Recents).
     *  Saved, so it is applied before any JavaScript runs on the next start. */
    Function("setSecureScreen") { on: Boolean ->
      Notifier.setSecure(context, on)
      appContext.currentActivity?.let { applySecure(it, on) }
    }
    OnActivityEntersForeground {
      val a = appContext.currentActivity ?: return@OnActivityEntersForeground
      applySecure(a, Notifier.secure(a))
      CallWindow.uncoverIfUnlocked(a)
    }

    /** The app was opened from a call notification (Answer / tap) — read once. */
    Function("consumeCallAction") {
      val activity = appContext.currentActivity
      takeCallAction(activity, activity?.intent, false)
    }
    OnNewIntent { intent -> takeCallAction(appContext.currentActivity, intent, true) }

    /** While a call rings / runs it may show over the lock screen; afterwards the lock screen comes back. */
    Function("setShowWhenLocked") { on: Boolean ->
      val a = appContext.currentActivity ?: return@Function
      CallWindow.setOverLock(a, on)
    }
    /** The call screen is up: remove "Connecting call…" (shown on a locked phone so chats stay hidden). */
    Function("hideCallCover") { appContext.currentActivity?.let { CallWindow.uncover(it) } }
    /** Home-screen shortcuts for chosen chats; chat shortcuts not in `keep` are disabled. */
    /** Google Play in-app updates (see PlayUpdates). */
    AsyncFunction("checkPlayUpdate") { promise: Promise ->
      try {
        playUpdates().check { info, err -> if (info != null) promise.resolve(info) else promise.reject(CodedException("PLAY_UNAVAILABLE", err?.message ?: "Play updates unavailable", err)) }
      } catch (e: Exception) {
        promise.reject(CodedException("PLAY_UNAVAILABLE", e.message ?: "Play updates unavailable", e))
      }
    }
    AsyncFunction("startPlayUpdate") { immediate: Boolean, promise: Promise ->
      val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject(CodedException("NO_ACTIVITY", "Vaanio isn’t open", null))
      try {
        playUpdates().start(activity, immediate) { ok, err -> if (ok != null) promise.resolve(ok) else promise.reject(CodedException("PLAY_UNAVAILABLE", err?.message ?: "Play updates unavailable", err)) }
      } catch (e: Exception) {
        promise.reject(CodedException("PLAY_UNAVAILABLE", e.message ?: "Play updates unavailable", e))
      }
    }
    Function("completePlayUpdate") { try { playUpdates().complete() } catch (_: Exception) {} }

    Function("syncChatShortcuts") { json: String, keep: List<String>? -> AppShortcuts.sync(context, json, keep) }
    Function("clearChatShortcuts") { AppShortcuts.disableExcept(context, emptySet()) }
    /** Video calls: the screen doesn't turn off by itself. */
    Function("setKeepScreenOn") { on: Boolean -> appContext.currentActivity?.let { CallWindow.keepScreenOn(it, on) } }

    /** Is the phone on mobile data while roaming? Wi-Fi is never roaming. */
    Function("isRoaming") {
      val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return@Function false
      try {
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return@Function false
        if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return@Function false
        !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_ROAMING)
      } catch (_: Exception) {
        try {
          (context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager)?.isNetworkRoaming ?: false
        } catch (_: Exception) {
          false
        }
      }
    }

    /** Android 14+: full-screen call alerts need the user's OK for non-default dialer apps. */
    Function("canUseFullScreenIntent") {
      if (Build.VERSION.SDK_INT < 34) true else context.getSystemService(NotificationManager::class.java)?.canUseFullScreenIntent() ?: false
    }
    Function("openFullScreenIntentSettings") {
      val i = if (Build.VERSION.SDK_INT >= 34) {
        Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}"))
      } else {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      }
      context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    /** "Get calls and messages when Vaanio is closed": the phone maker, and whether Android restricts Vaanio. */
    Function("deviceMaker") { Build.MANUFACTURER.orEmpty().lowercase() }
    Function("isBackgroundRestricted") {
      if (Build.VERSION.SDK_INT < 28) false else (context.getSystemService(Context.ACTIVITY_SERVICE) as? android.app.ActivityManager)?.isBackgroundRestricted ?: false
    }
    /** The maker's auto-start list (known screens, tried in turn). False when none opened. */
    Function("openAutostartSettings") {
      for ((pkg, cls) in AUTOSTART_SCREENS) {
        try {
          context.startActivity(Intent().setClassName(pkg, cls).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          return@Function true
        } catch (_: Exception) {
          // not this phone's screen
        }
      }
      false
    }
    /** App info, where Battery › Unrestricted is (no special permission needed). */
    /** Xiaomi: Other permissions ("Show on lock screen", pop-ups from the background) for the call screen.
     *  False when this phone has no such screen. */
    /** Samsung: Battery, where "Never sleeping apps" keeps calls and messages coming. False when none opened. */
    Function("openSamsungBattery") {
      for ((pkg, cls) in SAMSUNG_BATTERY_SCREENS) {
        try {
          context.startActivity(Intent().setClassName(pkg, cls).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          return@Function true
        } catch (_: Exception) {
          // not this One UI version's screen
        }
      }
      false
    }
    Function("openLockScreenPermissions") {
      for (cls in MIUI_PERMISSION_SCREENS) {
        try {
          context.startActivity(Intent("miui.intent.action.APP_PERM_EDITOR").setClassName("com.miui.securitycenter", cls).putExtra("extra_pkgname", context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          return@Function true
        } catch (_: Exception) {
          // not this MIUI version's screen
        }
      }
      false
    }
    Function("openAppDetails") {
      val i = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
      context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    Function("openNotificationSettings") {
      val i = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** "Default" / a ringtone's name, as the phone calls it. */
    Function("toneTitle") { uri: String, ringtone: Boolean -> if (uri == "none") "None" else title(toUri(uri, ringtone)) }

    /** The phone's own sound picker. Resolves { uri, title } — uri "none" for Silent — or null if cancelled. */
    AsyncFunction("pickTone") { ringtone: Boolean, current: String, promise: Promise ->
      val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject(CodedException("NO_ACTIVITY", "Vaanio isn’t open", null))
      pickPromise?.resolve(null)
      pickPromise = promise
      pickRingtone = ringtone
      val type = if (ringtone) RingtoneManager.TYPE_RINGTONE else RingtoneManager.TYPE_NOTIFICATION
      val i = Intent(RingtoneManager.ACTION_RINGTONE_PICKER)
        .putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, type)
        .putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, if (ringtone) "Ringtone" else "Notification tone")
        .putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
        .putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, true)
        .putExtra(RingtoneManager.EXTRA_RINGTONE_DEFAULT_URI, defaultUri(ringtone))
        .putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, toUri(current, ringtone))
      activity.startActivityForResult(i, pickRequest)
    }
    OnActivityResult { _, payload ->
      if (payload.requestCode != pickRequest) return@OnActivityResult
      val p = pickPromise ?: return@OnActivityResult
      pickPromise = null
      if (payload.resultCode != Activity.RESULT_OK || payload.data == null) return@OnActivityResult p.resolve(null)
      @Suppress("DEPRECATION")
      val picked: Uri? = payload.data!!.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI)
      val out = when {
        picked == null -> mapOf("uri" to "none", "title" to "None")
        picked == defaultUri(pickRingtone) -> mapOf("uri" to "default", "title" to if (pickRingtone) "Default ringtone" else "Default")
        else -> mapOf("uri" to picked.toString(), "title" to title(picked))
      }
      p.resolve(out)
    }

    /** Your own song as a tone: copied where the system can play it when Vaanio is closed. Android 10+. */
    AsyncFunction("importTone") { fileUri: String, name: String, mimeType: String, ringtone: Boolean ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw CodedException("UNSUPPORTED", "Needs Android 10 or newer", null)
      val resolver = context.contentResolver
      val clean = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").take(80).ifEmpty { "Vaanio tone" }
      val values = ContentValues().apply {
        put(MediaStore.Audio.Media.DISPLAY_NAME, clean)
        put(MediaStore.Audio.Media.TITLE, clean.substringBeforeLast('.'))
        put(MediaStore.Audio.Media.MIME_TYPE, mimeType.ifEmpty { "audio/mpeg" })
        put(MediaStore.Audio.Media.RELATIVE_PATH, if (ringtone) "Ringtones/Vaanio" else "Notifications/Vaanio")
        put(if (ringtone) MediaStore.Audio.Media.IS_RINGTONE else MediaStore.Audio.Media.IS_NOTIFICATION, 1)
        put(MediaStore.Audio.Media.IS_MUSIC, 0)
        put(MediaStore.Audio.Media.IS_PENDING, 1)
      }
      val target = resolver.insert(MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
        ?: throw CodedException("IMPORT_FAILED", "Couldn’t save the tone", null)
      try {
        val input = resolver.openInputStream(Uri.parse(fileUri)) ?: throw CodedException("IMPORT_FAILED", "Couldn’t read the file", null)
        input.use { src -> resolver.openOutputStream(target)!!.use { dst -> src.copyTo(dst) } }
        resolver.update(target, ContentValues().apply { put(MediaStore.Audio.Media.IS_PENDING, 0) }, null, null)
      } catch (e: Exception) {
        resolver.delete(target, null, null)
        throw if (e is CodedException) e else CodedException("IMPORT_FAILED", "Couldn’t save the tone", e)
      }
      try {
        context.grantUriPermission("com.android.systemui", target, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      } catch (_: Exception) {}
      mapOf("uri" to target.toString(), "title" to clean.substringBeforeLast('.'))
    }

    /** Preview a tone (or ring in the open app); `loop` for a ringtone. */
    Function("playTone") { uri: String, ringtone: Boolean, loop: Boolean ->
      stopSound()
      // the in-app incoming screen rings: the native ringer pauses, so only one rings (also for "none")
      if (ringtone && loop) CallRinger.appRinging(true)
      val u = toUri(uri, ringtone) ?: return@Function
      if (ringtone && loop) {
        looping = Bell.loop(context, u) ?: Bell.loop(context, Settings.System.DEFAULT_RINGTONE_URI)
        return@Function
      }
      val r = RingtoneManager.getRingtone(context, u) ?: return@Function
      r.audioAttributes = AudioAttributes.Builder()
        .setUsage(if (ringtone) AudioAttributes.USAGE_NOTIFICATION_RINGTONE else AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) r.isLooping = loop
      playing = r
      r.play()
    }
    Function("vibrate") { pattern: List<Double>, repeat: Boolean ->
      val v = context.getSystemService(Vibrator::class.java) ?: return@Function
      if (pattern.size < 2) return@Function
      val p = LongArray(pattern.size) { pattern[it].toLong() }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) v.vibrate(VibrationEffect.createWaveform(p, if (repeat) 0 else -1))
      else @Suppress("DEPRECATION") v.vibrate(p, if (repeat) 0 else -1)
      buzzing = v
    }
    Function("stopTone") { stopAppRing() }

    /** The open app rings this call: the call channel's ringtone and vibration (what the closed app rings
     *  with), under the ringer switch and Do Not Disturb. false: no caller id to ring for. */
    Function("ringInApp") { callId: String, callerId: String ->
      if (callId.isEmpty()) return@Function false
      stopSound()
      val plan = RingPlan.of(context, Notifier.callChannel(context), Notifier.callerUri(context, callerId), inApp = true)
      CallRinger.ringInApp(context, callId, plan)
      true
    }
    /** For conversation tones (ringRulesCore.ts toneAllowed): ringer switch, DND, audio mode, calls. */
    Function("soundState") {
      val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      val nm = context.getSystemService(NotificationManager::class.java)
      val mode = when (am?.ringerMode) { AudioManager.RINGER_MODE_SILENT -> "silent"; AudioManager.RINGER_MODE_VIBRATE -> "vibrate"; else -> "normal" }
      val filter = when (nm?.currentInterruptionFilter) {
        NotificationManager.INTERRUPTION_FILTER_ALL -> "all"
        NotificationManager.INTERRUPTION_FILTER_PRIORITY -> "priority"
        NotificationManager.INTERRUPTION_FILTER_ALARMS -> "alarms"
        NotificationManager.INTERRUPTION_FILTER_NONE -> "none"
        else -> "unknown"
      }
      mapOf("ringerMode" to mode, "filter" to filter, "audioMode" to (am?.mode ?: AudioManager.MODE_NORMAL), "inCall" to CallAudio.inCall, "ringing" to (Bell.playing || CallRinger.appRings))
    }
    /** { userId: E.164 } of saved contacts, from this phone's address book: DND "calls from contacts". */
    Function("setCallerNumbers") { json: String -> Notifier.setCallerNumbers(context, json) }
    // saved contact names: notifications and the call screen show these, not the profile name
    Function("setSavedNames") { json: String -> Notifier.setSavedNames(context, json) }

    OnDestroy {
      CallEvents.sink = null
      CallTelecom.jsGone()
      play?.stop()
      // JavaScript is gone, and the call with it: its ring too (later calls ring natively again)
      PingUpCallService.stop()
      stopAppRing()
      if (CallAudio.inCall) try { appContext.reactContext?.let { CallAudio.set(it, "off") } } catch (_: Exception) {}
      pickPromise?.resolve(null)
      pickPromise = null
    }
  }
}
