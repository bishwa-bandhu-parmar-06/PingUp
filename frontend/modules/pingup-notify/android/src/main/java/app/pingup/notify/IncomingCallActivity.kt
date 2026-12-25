package app.pingup.notify

import android.app.Activity
import android.content.Intent
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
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
  }

  private var call = JSONObject()
  private var callId = ""
  private var answering = false
  private val expire = Runnable { close() }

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

  override fun onStop() {
    super.onStop()
    if (current?.get() === this) showing = false
  }

  override fun onDestroy() {
    main.removeCallbacks(expire)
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
    window.statusBarColor = BG
    window.navigationBarColor = BG
  }

  private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

  private fun render() {
    val name = call.optString("name").ifEmpty { "PingUp" }
    val video = call.optString("media") == "video"
    val group = call.optBoolean("group")
    val caller = call.optString("caller")
    val kind = getString(when {
      group -> if (video) R.string.pingup_call_screen_group_video else R.string.pingup_call_screen_group_voice
      else -> if (video) R.string.pingup_call_screen_video else R.string.pingup_call_screen_voice
    })

    val root = FrameLayout(this).apply { setBackgroundColor(BG) }
    val top = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(dp(24), dp(72), dp(24), 0)
    }
    top.addView(text(kind, 15f, 0xB3FFFFFF.toInt()))
    top.addView(
      TextView(this).apply {
        text = initials(name)
        textSize = 40f
        setTextColor(0xFFFFFFFF.toInt())
        gravity = Gravity.CENTER
        typeface = Typeface.DEFAULT_BOLD
        background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(ACCENT) }
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      },
      LinearLayout.LayoutParams(dp(120), dp(120)).apply { topMargin = dp(36); bottomMargin = dp(24) },
    )
    top.addView(text(name, 28f, 0xFFFFFFFF.toInt()).apply { typeface = Typeface.DEFAULT_BOLD; maxLines = 2 })
    if (group && caller.isNotEmpty() && caller != name) top.addView(text(caller, 16f, 0xB3FFFFFF.toInt()))
    // a phone / WhatsApp call is on: answering puts it on hold (Telecom)
    if (CallTelecom.otherCallActive(this)) top.addView(text(getString(R.string.pingup_telecom_holds_other), 14f, 0xFFFFD27A.toInt()).apply { setPadding(0, dp(12), 0, 0) })
    root.addView(top, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP))

    val buttons = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      setPadding(dp(32), 0, dp(32), dp(72))
    }
    buttons.addView(button(getString(R.string.pingup_call_decline), 0xFFE53935.toInt()) { decline() }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    buttons.addView(button(getString(R.string.pingup_call_answer), 0xFF22A447.toInt()) { answer() }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    root.addView(buttons, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    setContentView(root)
  }

  private fun text(s: String, size: Float, color: Int) = TextView(this).apply {
    text = s
    textSize = size
    setTextColor(color)
    gravity = Gravity.CENTER
  }

  private fun button(label: String, color: Int, onTap: () -> Unit): View {
    val col = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
    }
    val circle = TextView(this).apply {
      background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color) }
      contentDescription = label
      isClickable = true
      isFocusable = true
      setOnClickListener { onTap() }
    }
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
    val i = Intent(this, NotifyActionReceiver::class.java).setAction(NotifyActionReceiver.ACTION_DECLINE)
      .putExtra("callId", callId).putExtra("url", Notifier.declineUrl(this, call)).putExtra("token", call.optString("token"))
    sendBroadcast(i)
    close()
  }

  private fun close() {
    answering = false
    if (!isFinishing) finishAndRemoveTask()
  }

  private fun initials(name: String): String {
    val parts = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val s = parts.take(2).joinToString("") { it.substring(0, it.offsetByCodePoints(0, 1)) }
    return s.uppercase().ifEmpty { "P" }
  }
}

private const val BG = 0xFF0F0F12.toInt()
private const val ACCENT = 0xFF8B1E3F.toInt()
