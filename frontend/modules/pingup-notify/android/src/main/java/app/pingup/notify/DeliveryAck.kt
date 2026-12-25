package app.pingup.notify

import android.content.Context
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/** "This phone got the push": the sender sees ✓✓ even while PingUp is closed. Nothing is decrypted; the push's own
 *  signed token is the only credential, and it names only the messages that push is about. */
internal object DeliveryAck {
  private val TOKEN = Regex("^\\d{1,12}\\.[\\d-]{1,1300}\\.[A-Za-z0-9_-]{20,100}$")
  private val UUID = Regex("^[0-9a-fA-F-]{36}$")

  /** Blocking (FCM runs onMessageReceived off the main thread); a few seconds at most. */
  fun send(ctx: Context, to: String?, token: String?) {
    if (to == null || token == null || !UUID.matches(to) || !TOKEN.matches(token)) return
    val api = Notifier.settings(ctx).optString("apiUrl").trimEnd('/')
    if (!api.startsWith("https://") && !api.startsWith("http://")) return
    var conn: HttpURLConnection? = null
    try {
      conn = (URL("$api/api/v1/relay/delivered").openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 5_000
        readTimeout = 5_000
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
      }
      conn.outputStream.use { it.write(JSONObject().put("u", to).put("k", token).toString().toByteArray()) }
      conn.responseCode
    } catch (_: Exception) {
      // offline right now: the app's own receipt gives the ✓✓ when it next opens
    } finally {
      conn?.disconnect()
    }
  }
}
