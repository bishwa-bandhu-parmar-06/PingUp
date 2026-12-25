package app.pingup.notify

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import java.lang.ref.WeakReference

/** Opened from a call (notification or the incoming-call screen): over the lock screen at once, not after
 *  JavaScript starts. The extras stay for the module's consumeCallAction. */
class PingUpNotifyPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(object : ReactActivityLifecycleListener {
      private var activity: WeakReference<Activity>? = null

      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        this.activity = WeakReference(activity)
        // not when reopened from Recents with the old intent
        if (savedInstanceState == null && fromCall(activity.intent)) CallWindow.open(activity)
      }

      override fun onNewIntent(intent: Intent?): Boolean {
        if (fromCall(intent)) activity?.get()?.let { CallWindow.open(it) }
        return false
      }
    })

  private fun fromCall(i: Intent?) = i != null && (i.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0 &&
    i.getStringExtra(Notifier.EXTRA_ACTION) != null && i.getStringExtra(Notifier.EXTRA_CALL) != null
}
