package app.pingup.notify

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import java.lang.ref.WeakReference
import org.json.JSONObject

/** Opened from a call (notification or the incoming-call screen): over the lock screen at once, not after
 *  JavaScript starts. The extras stay for the module's consumeCallAction. */
class PingUpNotifyPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(object : ReactActivityLifecycleListener {
      private var activity: WeakReference<Activity>? = null

      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        this.activity = WeakReference(activity)
        // not when reopened from Recents with the old intent
        if (savedInstanceState == null && fromCall(activity.intent)) opened(activity, activity.intent)
      }

      override fun onNewIntent(intent: Intent?): Boolean {
        if (fromCall(intent)) activity?.get()?.let { opened(it, intent) }
        return false
      }
    })

  /** Answer stops the ring at once, not after JavaScript starts (3–8 s on a cold start). */
  private fun opened(a: Activity, i: Intent?) {
    val answer = answers(i)
    CallWindow.open(a, answer)
    if (answer) callId(i)?.let { Notifier.callOver(a, it, closeScreen = false) }
  }

  private fun answers(i: Intent?) = i?.getStringExtra(Notifier.EXTRA_ACTION) == "answer"

  private fun callId(i: Intent?): String? =
    try { JSONObject(i?.getStringExtra(Notifier.EXTRA_CALL) ?: "").optString("callId").ifEmpty { null } } catch (_: Exception) { null }

  /** not from Recents, and not an old tap replayed (see Notifier.claimCallAction) */
  private fun fromCall(i: Intent?): Boolean {
    if (i == null || (i.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false
    if (i.getStringExtra(Notifier.EXTRA_ACTION) == null || i.getStringExtra(Notifier.EXTRA_CALL) == null) return false
    val at = i.getLongExtra(Notifier.EXTRA_AT, 0L)
    return at <= 0 || System.currentTimeMillis() - at <= CallActionGuard.MAX_AGE_MS
  }
}
