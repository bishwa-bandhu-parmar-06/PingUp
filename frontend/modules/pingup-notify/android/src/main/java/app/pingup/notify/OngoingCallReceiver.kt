package app.pingup.notify

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle

/** Mute / Unmute / Hang up on the ongoing-call notification; the app does the work (CallMediaHost). */
class OngoingCallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = when (intent.action) {
      ACTION_MUTE -> "mute"
      ACTION_UNMUTE -> "unmute"
      ACTION_HANGUP -> "hangup"
      else -> return
    }
    // no JavaScript: no call is running, only a leftover notification
    if (!CallEvents.jsAlive) {
      if (action == "hangup") PingUpCallService.stop()
      return
    }
    CallEvents.emit(EVENT, Bundle().apply { putString("action", action) })
    // the button flips at once; the app's next update confirms it
    if (action != "hangup") PingUpCallService.setMuted(action == "mute")
  }

  companion object {
    const val EVENT = "onOngoingCall"
    const val ACTION_MUTE = "app.pingup.notify.ONGOING_MUTE"
    const val ACTION_UNMUTE = "app.pingup.notify.ONGOING_UNMUTE"
    const val ACTION_HANGUP = "app.pingup.notify.ONGOING_HANGUP"
  }
}
