package app.pingup.pip

import android.app.Activity
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.os.Build
import android.util.Rational
import androidx.activity.ComponentActivity
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.content.ContextCompat
import androidx.core.util.Consumer
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Picture-in-picture for video calls: auto-enters on Home / app switch (Android 12+), or from onUserLeaveHint
 *  before that. The window shows whatever React Native draws (the app draws only the remote video then). */
class PingUpPipModule : Module() {
  private var enabled = false
  private var muted = false
  private var aspect = Rational(9, 16)
  private var watched: ComponentActivity? = null
  private var receiver: BroadcastReceiver? = null
  private val pipListener = Consumer<PictureInPictureModeChangedInfo> { info ->
    sendEvent("onPipChange", mapOf("active" to info.isInPictureInPictureMode))
  }

  private val activity: Activity? get() = appContext.currentActivity

  private fun supported(a: Activity?): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && a?.packageManager?.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) == true

  /** the window's buttons: mute / unmute and hang up, answered by a receiver only this app can reach */
  private fun actions(a: Activity): List<RemoteAction> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return emptyList()
    fun action(name: String, icon: Int, title: String, code: Int): RemoteAction {
      val intent = Intent(ACTION).setPackage(a.packageName).putExtra(EXTRA, name)
      val pi = PendingIntent.getBroadcast(a, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      return RemoteAction(Icon.createWithResource(a, icon), title, title, pi)
    }
    return listOf(
      // titles in the app's language (string resources)
      if (muted) action("unmute", R.drawable.pip_mic_off, a.getString(R.string.pingup_pip_unmute), 1) else action("mute", R.drawable.pip_mic, a.getString(R.string.pingup_pip_mute), 1),
      action("hangup", R.drawable.pip_hangup, a.getString(R.string.pingup_pip_end), 2),
    )
  }

  private fun params(a: Activity): PictureInPictureParams? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
    val b = PictureInPictureParams.Builder().setAspectRatio(aspect).setActions(if (enabled) actions(a) else emptyList())
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setAutoEnterEnabled(enabled).setSeamlessResizeEnabled(false)
    return b.build()
  }

  private fun apply() {
    val a = activity ?: return
    if (!supported(a)) return
    watch(a)
    try {
      params(a)?.let { a.setPictureInPictureParams(it) }
    } catch (_: IllegalStateException) {
      // the manifest doesn't allow PiP (an older build): nothing to do
    }
  }

  private fun enter(): Boolean {
    val a = activity ?: return false
    if (!enabled || !supported(a) || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    return try {
      params(a)?.let { a.enterPictureInPictureMode(it) } ?: false
    } catch (_: IllegalStateException) {
      false
    }
  }

  private fun watch(a: Activity) {
    val c = a as? ComponentActivity ?: return
    if (watched === c) return
    watched?.removeOnPictureInPictureModeChangedListener(pipListener)
    c.addOnPictureInPictureModeChangedListener(pipListener)
    watched = c
    if (receiver == null) {
      val r = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
          sendEvent("onPipAction", mapOf("action" to (intent.getStringExtra(EXTRA) ?: return)))
        }
      }
      ContextCompat.registerReceiver(a.applicationContext, r, IntentFilter(ACTION), ContextCompat.RECEIVER_NOT_EXPORTED)
      receiver = r
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PingUpPip")
    Events("onPipChange", "onPipAction")

    Function("isSupported") { supported(activity) }
    Function("isActive") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && activity?.isInPictureInPictureMode == true }

    /** a video call is up (or not): Home / Recents shrinks it into the PiP window */
    AsyncFunction("setEnabled") { on: Boolean, width: Int, height: Int, isMuted: Boolean ->
      enabled = on
      muted = isMuted
      if (width > 0 && height > 0) {
        // Android allows 1:2.39 to 2.39:1
        val r = width.toFloat() / height
        aspect = if (r < 0.42f) Rational(100, 239) else if (r > 2.39f) Rational(239, 100) else Rational(width, height)
      }
      apply()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("enter") { enter() }.runOnQueue(Queues.MAIN)

    // before Android 12 there's no auto-enter: Home / Recents tells us here
    OnUserLeavesActivity {
      if (enabled && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) enter()
    }

    OnActivityEntersForeground { activity?.let { if (supported(it)) watch(it) } }

    OnDestroy {
      watched?.removeOnPictureInPictureModeChangedListener(pipListener)
      watched = null
      receiver?.let { r -> try { appContext.reactContext?.applicationContext?.unregisterReceiver(r) } catch (_: Exception) {} }
      receiver = null
    }
  }

  companion object {
    private const val ACTION = "app.pingup.pip.ACTION"
    private const val EXTRA = "action"
  }
}
