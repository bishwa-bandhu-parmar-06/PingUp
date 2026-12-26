package app.pingup.notify

import android.content.Context
import android.net.Uri
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/** "This phone is ringing": the caller sees Ringing instead of Calling while PingUp is closed or the phone locked.
 *  The push's one-call token (the same as Decline) is the only credential. Off the main thread; never throws. */
internal object RingReceipt {
  private val UUID = Regex("^[0-9a-fA-F-]{36}$")
  private val TOKEN = Regex("^[A-Za-z0-9_.-]{20,300}$")

  fun send(ctx: Context, call: JSONObject) {
    // group rings have no Ringing state for the caller
    if (call.optBoolean("group")) return
    val callId = call.optString("callId")
    val token = call.optString("token")
    if (!UUID.matches(callId) || !TOKEN.matches(token)) return
    val api = Notifier.settings(ctx).optString("apiUrl").trimEnd('/')
    if (!api.startsWith("https://") && !api.startsWith("http://")) return
    val url = "$api/api/v1/calls/${Uri.encode(callId)}/ringing-from-push"
    try {
      Thread({
        // one retry: the radio may still be waking up
        if (!post(url, token)) {
          try { Thread.sleep(1_500) } catch (_: InterruptedException) { return@Thread }
          post(url, token)
        }
      }, "PingUpRingReceipt").start()
    } catch (_: Throwable) {
      // the caller just keeps seeing Calling
    }
  }

  /** true: the server answered (any status; a 4xx won't change on retry). */
  private fun post(url: String, token: String): Boolean {
    var c: HttpURLConnection? = null
    return try {
      c = (URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 4_000
        readTimeout = 4_000
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
      }
      c.outputStream.use { it.write(JSONObject().put("token", token).toString().toByteArray()) }
      c.responseCode < 500
    } catch (_: Exception) {
      false
    } finally {
      c?.disconnect()
    }
  }
}
