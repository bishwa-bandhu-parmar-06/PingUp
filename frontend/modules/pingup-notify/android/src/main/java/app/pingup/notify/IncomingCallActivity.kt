package app.pingup.notify

import android.animation.Animator
import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.lang.ref.WeakReference
import org.json.JSONObject

/** The incoming-call screen the call notification opens over the lock screen, before React Native has started.
 *  Answer hands the call to the app (CallWindow keeps it over the lock screen); Decline uses the push's token. */
class IncomingCallActivity : Activity() {
  companion object {
    const val EXTRA_UNTIL = "pingup.ringUntil"
    private var current: WeakReference<IncomingCallActivity>? = null
    private val main = Handler(Looper.getMainLooper())

    /** On screen right now (it isn't "the app in front" for notifications). */
    @Volatile var showing = false
      private set

    /** The ring stopped (hung up, answered elsewhere, declined, timed out): close it. null = whichever call. */
    fun dismiss(callId: String?) = main.post {
      val a = current?.get() ?: return@post
      if (callId == null || a.callId == callId) a.close()
    }

    /** The app is up over the lock screen with the call: this screen is no longer needed. */
    fun handedOff() = main.postDelayed({ current?.get()?.close() }, 600)

    /** Answered from a headset / watch / car: this screen (in front) shows "Connecting…" and opens Vaanio.
     *  false: it isn't showing that call. */
    fun answerFromSystem(callId: String): Boolean {
      val a = current?.get() ?: return false
      if (!showing || a.callId != callId) return false
      main.post { a.answer() }
      return true
    }
  }

  private var call = JSONObject()
  private var callId = ""
  private var answering = false
  private val expire = Runnable { close() }
  private val hush = Runnable { if (showing) Notifier.hushCall(this) }
  private var pulse: Animator? = null
  /** the rising arrows above Answer and Decline */
  private val hints = mutableListOf<Animator>()
  private var status: TextView? = null
  private var buttons: View? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    overLock()
    if (!load(intent)) return
    current = WeakReference(this)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    load(intent)
  }

  override fun onStart() {
    super.onStart()
    showing = true
  }

  override fun onResume() {
    super.onResume()
    // no call pop-up over this screen; again once a dozing screen has woken (the pop-up comes late)
    Notifier.hushCall(this)
    main.postDelayed(hush, 3_000)
  }

  override fun onPause() {
    main.removeCallbacks(hush)
    super.onPause()
  }

  override fun onStop() {
    super.onStop()
    if (current?.get() === this) showing = false
  }

  override fun onDestroy() {
    main.removeCallbacks(expire)
    pulse?.cancel()
    stopHints()
    if (current?.get() === this) {
      current = null
      showing = false
    }
    super.onDestroy()
  }

  /** false: nothing (or no longer anything) to ring for. */
  private fun load(i: Intent?): Boolean {
    val raw = i?.getStringExtra(Notifier.EXTRA_CALL)
    val j = try { JSONObject(raw ?: "") } catch (_: Exception) { null }
    val id = j?.optString("callId").orEmpty()
    // cancelled before the screen came up
    if (j == null || id.isEmpty() || Notifier.prefs(this).getString("ringing", null) != id) {
      close()
      return false
    }
    call = j
    callId = id
    answering = false
    main.removeCallbacks(expire)
    val left = i!!.getLongExtra(EXTRA_UNTIL, 0L) - System.currentTimeMillis()
    main.postDelayed(expire, if (left > 0) left else 45_000L)
    render()
    return true
  }

  private fun overLock() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    window.statusBarColor = TOP
    window.navigationBarColor = BG
  }

  /** A volume key silences the ring, like WhatsApp; the call keeps ringing on screen. */
  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
    if (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_VOLUME_MUTE) {
      CallRinger.silence()
      return true
    }
    return super.onKeyDown(keyCode, event)
  }

  private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

  private fun render() {
    pulse?.cancel()
    stopHints()
    val name = call.optString("name").ifEmpty { "Vaanio" }
    val video = call.optString("media") == "video"
    val group = call.optBoolean("group")
    val caller = call.optString("caller")
    val kind = getString(when {
      group -> if (video) R.string.pingup_call_screen_group_video else R.string.pingup_call_screen_group_voice
      else -> if (video) R.string.pingup_call_screen_video else R.string.pingup_call_screen_voice
    })

    val root = FrameLayout(this).apply {
      background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(TOP, BG, BG))
    }
    val top = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(dp(24), dp(64), dp(24), 0)
    }
    top.addView(text(name, 30f, 0xFFFFFFFF.toInt()).apply { typeface = Typeface.DEFAULT_BOLD; maxLines = 2 })
    if (group && caller.isNotEmpty() && caller != name) top.addView(text(caller, 16f, 0xB3FFFFFF.toInt()).apply { setPadding(0, dp(4), 0, 0) })
    status = text(kind, 16f, 0xCCFFFFFF.toInt()).apply { setPadding(0, dp(8), 0, 0) }
    top.addView(status)
    // a phone / WhatsApp call is on: answering puts it on hold (Telecom)
    if (CallTelecom.otherCallActive(this)) top.addView(text(getString(R.string.pingup_telecom_holds_other), 14f, 0xFFFFD27A.toInt()).apply { setPadding(0, dp(12), 0, 0) })
    top.addView(avatar(name), LinearLayout.LayoutParams(dp(220), dp(220)).apply { topMargin = dp(40) })
    root.addView(top, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP))

    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      setPadding(dp(32), 0, dp(32), dp(72))
    }
    row.addView(button(getString(R.string.pingup_call_decline), RED, R.drawable.pingup_ic_call_end) { decline() }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    row.addView(button(getString(R.string.pingup_call_answer), GREEN, if (video) R.drawable.pingup_ic_videocam else R.drawable.pingup_ic_call) { answer() }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    buttons = row
    root.addView(row, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    setContentView(root)
  }

  /** Initials in a ringed circle, with a soft pulse behind it (none when the phone turns animations off). */
  private fun avatar(name: String): View {
    val box = FrameLayout(this)
    val rings = (0 until 2).map {
      View(this).apply {
        background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(0x558B1E3F) }
        alpha = 0f
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }
    }
    for (r in rings) box.addView(r, FrameLayout.LayoutParams(dp(128), dp(128), Gravity.CENTER))
    box.addView(
      TextView(this).apply {
        text = initials(name)
        textSize = 44f
        setTextColor(0xFFFFFFFF.toInt())
        gravity = Gravity.CENTER
        typeface = Typeface.DEFAULT_BOLD
        background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(ACCENT); setStroke(dp(3), 0x40FFFFFF) }
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      },
      FrameLayout.LayoutParams(dp(128), dp(128), Gravity.CENTER),
    )
    if (animationsOn()) {
      val set = AnimatorSet()
      set.playTogether(rings.mapIndexed { i, r ->
        AnimatorSet().apply {
          playTogether(
            ObjectAnimator.ofFloat(r, View.SCALE_X, 1f, 1.7f).apply { repeatCount = ValueAnimator.INFINITE },
            ObjectAnimator.ofFloat(r, View.SCALE_Y, 1f, 1.7f).apply { repeatCount = ValueAnimator.INFINITE },
            ObjectAnimator.ofFloat(r, View.ALPHA, 0.8f, 0f).apply { repeatCount = ValueAnimator.INFINITE },
          )
          duration = 1_800
          startDelay = i * 900L
        }
      })
      pulse = set
      set.start()
    }
    return box
  }

  private fun animationsOn(): Boolean = try {
    if (Build.VERSION.SDK_INT >= 26) ValueAnimator.areAnimatorsEnabled()
    else Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f
  } catch (_: Exception) {
    false
  }

  private fun text(s: String, size: Float, color: Int) = TextView(this).apply {
    text = s
    textSize = size
    setTextColor(color)
    gravity = Gravity.CENTER
  }

  private fun stopHints() {
    for (h in hints) h.cancel()
    hints.clear()
  }

  /** Three chevrons that rise and fade in turn (bottom first), so they read as an arrow pointing up. */
  private fun arrows(): LinearLayout {
    val box = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }
    val moving = animationsOn()
    for (i in 0 until ARROWS) {
      val v = ImageView(this).apply { setImageResource(R.drawable.pingup_ic_chevron_up); alpha = if (moving) 0.15f else 0.6f }
      box.addView(v, LinearLayout.LayoutParams(dp(22), dp(22)).apply { if (i > 0) topMargin = -dp(8) })
      if (!moving) continue
      // index from the bottom: the lowest arrow lights first
      val fromBottom = ARROWS - 1 - i
      val a = AnimatorSet().apply {
        playTogether(
          ObjectAnimator.ofFloat(v, View.ALPHA, 0.15f, 1f, 0.15f).apply { repeatCount = ValueAnimator.INFINITE; startDelay = fromBottom * 170L },
          ObjectAnimator.ofFloat(v, View.TRANSLATION_Y, dp(4).toFloat(), -dp(4).toFloat(), dp(4).toFloat()).apply { repeatCount = ValueAnimator.INFINITE; startDelay = fromBottom * 170L },
        )
        duration = 1_100
      }
      hints.add(a)
      a.start()
    }
    return box
  }

  /** Answer / Decline: swiped up to act (a tap only nudges it, so a pocket can't answer); screen readers click. */
  @SuppressLint("ClickableViewAccessibility")
  private fun button(label: String, color: Int, icon: Int, onTap: () -> Unit): View {
    val col = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
    }
    val up = arrows()
    val circle = FrameLayout(this).apply {
      background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color) }
      contentDescription = label
      isClickable = true
      isFocusable = true
      // TalkBack's double-tap: it can't swipe
      setOnClickListener { onTap() }
      addView(
        ImageView(this@IncomingCallActivity).apply {
          setImageResource(icon)
          importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        },
        FrameLayout.LayoutParams(dp(32), dp(32), Gravity.CENTER),
      )
    }
    val goal = dp(SWIPE_DP).toFloat()
    var startY = 0f
    var startAt = 0L
    circle.setOnTouchListener { v, e ->
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> { startY = e.rawY; startAt = e.eventTime; v.animate().cancel() }
        MotionEvent.ACTION_MOVE -> {
          val dy = (e.rawY - startY).coerceIn(-goal * 1.25f, 0f)
          v.translationY = dy
          val p = (-dy / goal).coerceIn(0f, 1f)
          up.alpha = 1f - p
          v.scaleX = 1f + 0.12f * p
          v.scaleY = v.scaleX
        }
        MotionEvent.ACTION_UP -> {
          val dy = e.rawY - startY
          val quick = dy < -dp(40) && e.eventTime - startAt < 250
          when {
            dy <= -goal || quick -> { v.animate().translationY(-goal * 1.25f).setDuration(120).start(); onTap() }
            dy > -dp(8) && dy < dp(8) -> v.animate().translationY(-dp(28).toFloat()).setDuration(160)
              .withEndAction { v.animate().translationY(0f).setDuration(260).start() }.start()
            else -> v.animate().translationY(0f).scaleX(1f).scaleY(1f).setDuration(200).start()
          }
          if (dy > -goal && !quick) up.animate().alpha(1f).setDuration(200).start()
        }
        MotionEvent.ACTION_CANCEL -> { v.animate().translationY(0f).scaleX(1f).scaleY(1f).setDuration(200).start(); up.alpha = 1f }
      }
      true
    }
    col.addView(up, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(6) })
    col.addView(circle, LinearLayout.LayoutParams(dp(72), dp(72)))
    col.addView(text(label, 14f, 0xFFFFFFFF.toInt()).apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10) })
    return col
  }

  private fun answer() {
    if (answering) return
    answering = true
    main.removeCallbacks(expire)
    // stop the ringtone now; this screen stays until the app is up over the lock screen
    Notifier.callOver(this, callId, closeScreen = false)
    pulse?.cancel()
    status?.text = getString(R.string.pingup_call_connecting)
    buttons?.let { it.alpha = 0.4f; it.isEnabled = false }
    try {
      startActivity(Notifier.callIntent(this, "answer", call))
    } catch (_: Exception) {
      close()
      return
    }
    // the app never came up (e.g. killed while starting): don't stay forever
    main.postDelayed({ if (answering) close() }, 8_000)
  }

  private fun decline() {
    if (answering) return
    val i = Intent(this, NotifyActionReceiver::class.java).setAction(NotifyActionReceiver.ACTION_DECLINE)
      .putExtra("callId", callId).putExtra("url", Notifier.declineUrl(this, call)).putExtra("token", call.optString("token"))
    sendBroadcast(i)
    close()
  }

  private fun close() {
    answering = false
    pulse?.cancel()
    if (!isFinishing) finishAndRemoveTask()
  }

  private fun initials(name: String): String {
    val parts = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val s = parts.take(2).joinToString("") { it.substring(0, it.offsetByCodePoints(0, 1)) }
    return s.uppercase().ifEmpty { "P" }
  }
}

private const val BG = 0xFF0F0F12.toInt()
private const val TOP = 0xFF3A0D1C.toInt()
private const val ACCENT = 0xFF8B1E3F.toInt()
private const val RED = 0xFFE53935.toInt()
private const val GREEN = 0xFF22A447.toInt()
/** same as swipeAnswerCore.ts SWIPE_ANSWER_DISTANCE */
private const val SWIPE_DP = 110
private const val ARROWS = 3
