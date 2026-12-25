package app.pingup.notify

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.os.bundleOf

/** Audio focus during a call: another app's call taking the sound is reported to JavaScript (onCallFocus),
 *  which holds and resumes the call (src/lib/callFocusCore.ts). Main thread only. */
@Suppress("DEPRECATION")
internal object CallFocus {
  private const val TAG = "PingUpFocus"
  private const val POLL_MS = 700L
  /** the other call's audio mode must be gone this long before the call comes back */
  private const val NORMAL_FOR_MS = 1_200L

  private val main = Handler(Looper.getMainLooper())
  private var am: AudioManager? = null
  private var request: AudioFocusRequest? = null
  private var on = false
  /** "gain", "loss" or "transient" ("duck" is reported but keeps the focus) */
  private var focus = "gain"
  private var mode = "normal"
  /** JavaScript held the call because of another app: our audio mode is released meanwhile */
  private var held = false
  private var sawOther = false
  private var normalSince = 0L
  /** the first request was refused (e.g. a phone call was on): asked again until granted */
  private var asking = false

  private val listener = AudioManager.OnAudioFocusChangeListener { change -> main.post { changed(change) } }
  private val poll: Runnable = object : Runnable {
    override fun run() {
      if (!on) return
      if (asking) am?.let { if (ask(it)) asking = false }
      check()
      if (held || asking || focus != "gain") main.postDelayed(this, POLL_MS)
    }
  }

  /** A call's audio started (CallAudio, route no longer "off"). */
  fun start(ctx: Context) {
    if (on) return
    val a = am ?: ctx.applicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    am = a
    on = true
    focus = "gain"
    held = false
    mode = modeName(a.mode)
    asking = !ask(a)
    if (asking) main.postDelayed(poll, POLL_MS)
  }

  /** The call is over: focus goes back to whoever wants it. */
  fun stop() {
    if (!on) return
    on = false
    held = false
    asking = false
    main.removeCallbacks(poll)
    val a = am ?: return
    try {
      if (Build.VERSION.SDK_INT >= 26) request?.let { a.abandonAudioFocusRequest(it) } else a.abandonAudioFocus(listener)
    } catch (_: Exception) {}
    request = null
  }

  /** From JavaScript: the call was held (true) or resumed (false) because of another app's call. */
  fun setHeld(ctx: Context, value: Boolean) {
    main.post {
      if (!on || held == value) return@post
      held = value
      if (value) {
        sawOther = false
        normalSince = 0L
        CallAudio.suspend()
        main.removeCallbacks(poll)
        main.postDelayed(poll, POLL_MS)
      } else {
        CallAudio.resume()
        am?.let { if (focus != "gain") ask(it) }
      }
    }
  }

  private fun ask(a: AudioManager): Boolean = try {
    val r = if (Build.VERSION.SDK_INT >= 26) {
      val req = request ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setAcceptsDelayedFocusGain(false)
        .setWillPauseWhenDucked(false)
        .setOnAudioFocusChangeListener(listener, main)
        .build()
      request = req
      a.requestAudioFocus(req)
    } else {
      a.requestAudioFocus(listener, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN)
    }
    val ok = r == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    if (ok) focus = "gain"
    ok
  } catch (e: Exception) {
    Log.w(TAG, "focus request failed", e)
    false
  }

  private fun changed(change: Int) {
    if (!on) return
    val kind = when (change) {
      AudioManager.AUDIOFOCUS_GAIN, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK -> "gain"
      AudioManager.AUDIOFOCUS_LOSS -> "loss"
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> "transient"
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> "duck"
      else -> return
    }
    if (kind != "duck") focus = kind
    am?.let { mode = modeName(it.mode) }
    // e.g. a declined phone call left the phone in normal mode: the call's own mode and route come back
    if (kind == "gain" && !held) CallAudio.reapply()
    emit(kind)
    if (focus != "gain" || held) {
      main.removeCallbacks(poll)
      main.postDelayed(poll, POLL_MS)
    }
  }

  /** Mode changes are reported while the focus is lost (a ringing call becomes a live one). While held, the
   *  other call is over once the phone stays in normal mode: take the focus back. */
  private fun check() {
    val a = am ?: return
    val m = modeName(a.mode)
    if (m != mode) {
      mode = m
      if (focus != "gain") emit(focus)
    }
    if (!held) return
    if (m != "normal") {
      sawOther = true
      normalSince = 0L
      return
    }
    if (!sawOther) return
    val now = SystemClock.elapsedRealtime()
    if (normalSince == 0L) normalSince = now
    if (now - normalSince >= NORMAL_FOR_MS && ask(a)) emit("gain")
  }

  private fun emit(kind: String) = CallEvents.emit("onCallFocus", bundleOf("focus" to kind, "mode" to mode))

  fun modeName(m: Int): String = when (m) {
    AudioManager.MODE_NORMAL -> "normal"
    AudioManager.MODE_RINGTONE -> "ringtone"
    AudioManager.MODE_IN_CALL -> "in_call"
    AudioManager.MODE_IN_COMMUNICATION -> "in_communication"
    4 -> "call_screening" // AudioManager.MODE_CALL_SCREENING (API 30)
    else -> "other"
  }
}
