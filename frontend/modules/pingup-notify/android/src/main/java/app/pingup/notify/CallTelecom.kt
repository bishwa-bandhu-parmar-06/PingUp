package app.pingup.notify

import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.os.bundleOf
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlResult
import androidx.core.telecom.CallControlScope
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** Vaanio calls as self-managed calls in Android Telecom (Jetpack core-telecom), Android 9+: a phone or WhatsApp
 *  call then holds a Vaanio call instead of ending it. Optional: any failure leaves the call as it was.
 *  At most one Telecom call (the Vaanio call session). State lives on the main thread. */
internal object CallTelecom {
  private const val TAG = "PingUpTelecom"
  /** cross-app hold of self-managed calls came with Android 9; on 8 a phone call would end ours */
  private const val MIN_SDK = 28
  /** a ring this app's JavaScript never took over ends this long after its timeout */
  private const val RING_GRACE_MS = 5_000L

  private sealed class Op {
    object Answer : Op()
    object Active : Op()
    object Inactive : Op()
    class End(val cause: Int) : Op()
    class Video(val on: Boolean) : Op()
    class Endpoint(val to: CallEndpointCompat) : Op()
  }

  private class Session(val key: String, val incoming: Boolean, var video: Boolean, val call: JSONObject?) {
    val ops = Channel<Op>(Channel.UNLIMITED)
    var control: CallControlScope? = null
    var job: Job? = null
    /** ringing, dialing, active, inactive, ended */
    var state = if (incoming) "ringing" else "dialing"
    /** JavaScript knows this call (it sent its key) */
    var claimed = false
    var endpoints: List<CallEndpointCompat> = emptyList()
    var current: CallEndpointCompat? = null
  }

  private val main = Handler(Looper.getMainLooper())
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private var app: Context? = null
  private var manager: CallsManager? = null
  /** registration failed: no Telecom for the rest of this process */
  private var broken = false
  private var session: Session? = null
  /** the call Telecom refused: not added again (it goes on without Telecom) */
  private var failedKey: String? = null

  /** Telecom can be used here (registers Vaanio on first use). */
  fun enabled(ctx: Context): Boolean {
    if (Build.VERSION.SDK_INT < MIN_SDK || broken) return false
    if (manager != null) return true
    return try {
      val m = CallsManager(ctx.applicationContext)
      m.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE or CallsManager.CAPABILITY_SUPPORTS_VIDEO_CALLING)
      app = ctx.applicationContext
      manager = m
      true
    } catch (e: Throwable) {
      Log.w(TAG, "Telecom registration failed; calls go on without it", e)
      broken = true
      false
    }
  }

  /** The current Vaanio call is live in Telecom (Telecom then asks for hold / resume itself). */
  fun managed(): Boolean = session?.let { it.control != null && it.state != "ended" } ?: false

  /** Telecom owns the call's audio focus, also while it is still being added (slow on some Samsungs). */
  fun ownsFocus(): Boolean = session?.let { it.state != "ended" } ?: false

  /** Answering a Vaanio call now would hold another app's call (no phone-state permission: the audio mode). */
  fun otherCallActive(ctx: Context): Boolean = try {
    val a = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    val m = a?.mode ?: AudioManager.MODE_NORMAL
    enabled(ctx) && !CallAudio.inCall && (m == AudioManager.MODE_IN_CALL || m == AudioManager.MODE_IN_COMMUNICATION || m == 4)
  } catch (_: Exception) {
    false
  }

  /** From JavaScript: { key, state: ringing|dialing|active|held|none, name, video, incoming }. */
  fun update(ctx: Context, json: String) {
    val j = try { JSONObject(json) } catch (_: Exception) { return }
    val c = ctx.applicationContext
    main.post {
      try {
        apply(c, j)
      } catch (e: Throwable) {
        Log.w(TAG, "Telecom update failed", e)
      }
    }
  }

  private fun apply(ctx: Context, j: JSONObject) {
    val key = j.optString("key")
    val want = j.optString("state")
    if (key.isEmpty()) return
    var s = session
    if (want == "none") {
      if (s?.key == key) end(s, if (s.state == "ringing") DisconnectCause.REJECTED else DisconnectCause.LOCAL)
      return
    }
    if (s != null && s.key != key) {
      end(s, DisconnectCause.LOCAL)
      s = null
    }
    if (s == null) {
      if (key == failedKey || !enabled(ctx)) return
      s = start(j.optString("name").ifEmpty { "Vaanio" }, key, j.optBoolean("incoming"), j.optBoolean("video"), null) ?: return
    }
    s.claimed = true
    val video = j.optBoolean("video")
    if (video != s.video) {
      s.video = video
      s.ops.trySend(Op.Video(video))
    }
    when (want) {
      "active" -> if (s.state == "ringing") s.ops.trySend(Op.Answer) else if (s.state != "active") s.ops.trySend(Op.Active)
      "held" -> if (s.state == "active") s.ops.trySend(Op.Inactive)
    }
  }

  /** The call notification rings (also with Vaanio closed): Telecom learns of the incoming call. */
  fun ringing(ctx: Context, call: JSONObject, timeoutMs: Long) {
    val c = ctx.applicationContext
    main.post {
      try {
        val key = call.optString("callId")
        if (key.isEmpty() || session != null || !enabled(c)) return@post
        val s = start(call.optString("name").ifEmpty { "Vaanio" }, key, true, call.optString("media") == "video", call) ?: return@post
        main.postDelayed({ if (session === s && s.state == "ringing" && !s.claimed) end(s, DisconnectCause.MISSED) }, timeoutMs + RING_GRACE_MS)
      } catch (e: Throwable) {
        Log.w(TAG, "Telecom ring failed", e)
      }
    }
  }

  /** The ring ended without JavaScript (declined from the notification, the caller hung up). */
  fun ringEnded(callId: String?) {
    main.post {
      val s = session ?: return@post
      if (s.state == "ringing" && (callId == null || callId == s.key)) end(s, DisconnectCause.REJECTED)
    }
  }

  /** JavaScript is gone, and the calls it ran with it. */
  fun jsGone() {
    main.post { session?.let { if (it.claimed) end(it, DisconnectCause.LOCAL) } }
  }

  /** CallAudio's route through Telecom's endpoints. False: not in Telecom (CallAudio uses AudioManager). */
  fun route(route: String): Boolean {
    val s = session ?: return false
    if (s.control == null || s.state == "ended" || s.state == "ringing" || s.endpoints.isEmpty()) return false
    val of = { type: Int -> s.endpoints.firstOrNull { it.type == type } }
    val headset = of(CallEndpointCompat.TYPE_BLUETOOTH) ?: of(CallEndpointCompat.TYPE_WIRED_HEADSET)
    val pick = when (route) {
      "speaker" -> of(CallEndpointCompat.TYPE_SPEAKER)
      "earpiece" -> headset ?: of(CallEndpointCompat.TYPE_EARPIECE)
      else -> headset ?: of(CallEndpointCompat.TYPE_SPEAKER)
    } ?: return false
    if (pick != s.current) s.ops.trySend(Op.Endpoint(pick))
    return true
  }

  private fun start(name: String, key: String, incoming: Boolean, video: Boolean, call: JSONObject?): Session? {
    val m = manager ?: return null
    val s = Session(key, incoming, video, call)
    session = s
    val attrs = CallAttributesCompat(
      name,
      Uri.fromParts("pingup", key, null),
      if (incoming) CallAttributesCompat.DIRECTION_INCOMING else CallAttributesCompat.DIRECTION_OUTGOING,
      if (video) CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
      CallAttributesCompat.SUPPORTS_SET_INACTIVE,
    )
    s.job = scope.launch {
      try {
        m.addCall(
          attrs,
          { _ -> withContext(Dispatchers.Main) { fromSystem(s, "answer") } },
          { _ -> withContext(Dispatchers.Main) { fromSystem(s, "end") } },
          { withContext(Dispatchers.Main) { fromSystem(s, "resume") } },
          { withContext(Dispatchers.Main) { fromSystem(s, "hold") } },
        ) {
          s.control = this
          launch { availableEndpoints.collect { s.endpoints = it; CallAudio.telecomChanged() } }
          launch { currentCallEndpoint.collect { s.current = it } }
          launch { for (op in s.ops) run(s, this@addCall, op) }
          CallAudio.telecomChanged()
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Throwable) {
        // OEM Telecom quirks: the call goes on exactly as without Telecom
        Log.w(TAG, "Telecom call failed; going on without it", e)
        withContext(Dispatchers.Main + NonCancellable) { failedKey = s.key }
      } finally {
        withContext(Dispatchers.Main + NonCancellable) { finished(s) }
      }
    }
    return s
  }

  private suspend fun run(s: Session, c: CallControlScope, op: Op) {
    try {
      val r: CallControlResult = when (op) {
        Op.Answer -> c.answer(if (s.video) CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL).also { if (it is CallControlResult.Success) s.state = "active" }
        Op.Active -> c.setActive().also { if (it is CallControlResult.Success) s.state = "active" }
        Op.Inactive -> c.setInactive().also { if (it is CallControlResult.Success) s.state = "inactive" }
        is Op.Video -> c.requestCallType(if (op.on) CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL)
        is Op.Endpoint -> c.requestEndpointChange(op.to)
        is Op.End -> {
          s.state = "ended"
          val res = c.disconnect(DisconnectCause(op.cause))
          s.ops.close()
          // the platform normally ends the session; never leave it hanging
          main.postDelayed({ s.job?.cancel() }, 3_000)
          res
        }
      }
      if (r is CallControlResult.Error) Log.w(TAG, "Telecom $op refused: ${r.errorCode}")
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      Log.w(TAG, "Telecom $op failed", e)
    }
  }

  private fun end(s: Session, cause: Int) {
    if (s.state == "ended") return
    if (s.control == null) {
      // still being added: ended as soon as it is up (or cancelled)
      s.ops.trySend(Op.End(cause))
      main.postDelayed({ if (s.control == null) s.job?.cancel() }, 5_000)
    } else {
      s.ops.trySend(Op.End(cause))
    }
    if (session === s) session = null
    s.state = "ended"
    CallAudio.telecomChanged()
  }

  private fun finished(s: Session) {
    s.control = null
    s.ops.close()
    // a failed add or a lost session never ends the Vaanio call (only Telecom's own disconnect request does)
    if (session === s) session = null
    s.state = "ended"
    CallAudio.telecomChanged()
  }

  /** Telecom (a headset, car, watch, or another app's call) asks for something. */
  private fun fromSystem(s: Session, action: String) {
    when (action) {
      // only an active call can be held: Samsung sends one as a new call takes focus, before it is active
      "hold" -> if (s.state == "active") s.state = "inactive" else return
      "resume", "answer" -> s.state = "active"
      "end" -> {
        if (s.state == "ended") return
        s.state = "ended"
        if (session === s) session = null
      }
    }
    if (s.claimed && CallEvents.jsAlive) {
      CallEvents.emit("onTelecom", bundleOf("action" to action, "key" to s.key))
      return
    }
    // a ring JavaScript doesn't know about (Vaanio closed): answer / decline like the notification's buttons
    val call = s.call ?: return
    val ctx = app ?: return
    when (action) {
      "answer" -> answerFromNotification(ctx, call)
      "end" -> declineFromNotification(ctx, call)
    }
  }

  private fun answerFromNotification(ctx: Context, call: JSONObject) {
    val out = bundleOf("action" to "answer", "callId" to call.optString("callId"), "chatId" to call.optString("chatId"), "media" to call.optString("media"), "callerId" to call.optString("callerId"), "group" to call.optBoolean("group"))
    try {
      val id = call.optString("callId")
      Notifier.callOver(ctx, id, closeScreen = false)
      // the incoming-call screen is in front: it opens Vaanio (Android 10+ blocks starts from the background)
      if (!IncomingCallActivity.answerFromSystem(id)) Notifier.openToAnswer(ctx, call)
    } catch (e: Exception) {
      Log.w(TAG, "couldn't open Vaanio to answer", e)
    }
    // a running app answers from the event even if Android kept it in the background
    if (CallEvents.jsAlive) CallEvents.emit("onCallAction", out)
  }

  private fun declineFromNotification(ctx: Context, call: JSONObject) {
    try {
      val i = Intent(ctx, NotifyActionReceiver::class.java).setAction(NotifyActionReceiver.ACTION_DECLINE)
        .putExtra("callId", call.optString("callId")).putExtra("url", Notifier.declineUrl(ctx, call)).putExtra("token", call.optString("token"))
      ctx.sendBroadcast(i)
    } catch (e: Exception) {
      Log.w(TAG, "couldn't decline", e)
    }
  }
}
