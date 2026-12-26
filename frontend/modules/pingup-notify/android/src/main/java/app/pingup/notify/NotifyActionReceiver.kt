package app.pingup.notify

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/** Notification buttons that work without opening PingUp: Decline a call, Mark as read, and swipe-away bookkeeping. */
class NotifyActionReceiver : BroadcastReceiver() {
  companion object {
    const val ACTION_DECLINE = "app.pingup.notify.DECLINE"
    const val ACTION_DISMISS_CHAT = "app.pingup.notify.DISMISS_CHAT"
    const val ACTION_DISMISS_MISSED = "app.pingup.notify.DISMISS_MISSED"
    const val ACTION_MARK_READ = "app.pingup.notify.MARK_READ"
    private val SAFE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
  }

  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      ACTION_DISMISS_CHAT -> intent.getStringExtra("chatId")?.let { Notifier.forgetChat(context, it) }
      ACTION_DISMISS_MISSED -> Notifier.prefs(context).edit().remove("missed").apply()
      ACTION_MARK_READ -> intent.getStringExtra("chatId")?.takeIf { SAFE_ID.matches(it) }?.let {
        Notifier.markReadLater(context, it)
        // the server hears now (read receipts if they're on), not only when PingUp next opens
        MessageTask.onRead(context, it)
      }
      ACTION_DECLINE -> {
        val callId = intent.getStringExtra("callId")
        Notifier.callOver(context, callId)
        CallTelecom.ringEnded(callId)
        val url = intent.getStringExtra("url").orEmpty()
        val token = intent.getStringExtra("token").orEmpty()
        if (url.startsWith("http") && token.isNotEmpty()) {
          val pending = goAsync()
          Thread {
            try {
              val c = URL(url).openConnection() as HttpURLConnection
              c.requestMethod = "POST"
              c.connectTimeout = 8_000
              c.readTimeout = 8_000
              c.doOutput = true
              c.setRequestProperty("content-type", "application/json")
              c.outputStream.use { it.write(JSONObject().put("token", token).toString().toByteArray()) }
              c.responseCode
              c.disconnect()
            } catch (_: Exception) {
              // offline: the caller's ring times out on its own
            } finally {
              pending.finish()
            }
          }.start()
        }
      }
    }
  }
}
