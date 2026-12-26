package app.pingup.notify

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView

/** The app's window during a call: over the lock screen, screen kept on, and the cover that hides chats until the
 *  call screen is up. */
internal object CallWindow {
  private const val COVER = "pingup_call_cover"
  /** a cover nobody removed by now: the call is over, so the lock screen comes back */
  private const val COVER_MAX_MS = 20_000L

  /** A call notification opened the app. Answer: covered even when unlocked, so the chats never flash before the
   *  call screen. */
  fun open(a: Activity, answer: Boolean = false) = a.runOnUiThread {
    if (answer || locked(a)) cover(a)
    overLock(a, true)
    // the native incoming-call screen handed the call over
    IncomingCallActivity.handedOff()
  }

  fun setOverLock(a: Activity, on: Boolean) = a.runOnUiThread {
    overLock(a, on)
    if (!on) removeCover(a)
  }

  fun uncover(a: Activity) = a.runOnUiThread { removeCover(a) }

  /** The phone was unlocked: nothing left to hide. */
  fun uncoverIfUnlocked(a: Activity) = a.runOnUiThread { if (!locked(a)) removeCover(a) }

  fun keepScreenOn(a: Activity, on: Boolean) = a.runOnUiThread {
    if (on) a.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    else a.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  private fun locked(a: Activity) = (a.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked ?: false

  private fun overLock(a: Activity, on: Boolean) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      a.setShowWhenLocked(on)
      a.setTurnScreenOn(on)
      return
    }
    @Suppress("DEPRECATION")
    val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
    if (on) a.window.addFlags(flags) else a.window.clearFlags(flags)
  }

  private fun cover(a: Activity) {
    val root = a.window.decorView as? ViewGroup ?: return
    removeCover(a)
    val view = FrameLayout(a).apply {
      tag = COVER
      setBackgroundColor(0xFF0F0F12.toInt())
      isClickable = true // touches don't reach the screen below
      addView(
        TextView(a).apply {
          text = a.getString(R.string.pingup_call_connecting)
          textSize = 18f
          setTextColor(0xFFFFFFFF.toInt())
        },
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER),
      )
    }
    root.addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    view.postDelayed({
      if (view.parent != null) {
        overLock(a, false)
        removeCover(a)
      }
    }, COVER_MAX_MS)
  }

  private fun removeCover(a: Activity) {
    val root = a.window.decorView as? ViewGroup ?: return
    root.findViewWithTag<FrameLayout>(COVER)?.let { root.removeView(it) }
  }
}
