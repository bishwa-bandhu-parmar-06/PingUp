package app.pingup.notify

import android.content.Context
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONObject

/** "This phone got the push": the sender sees ✓✓ even while PingUp is closed. Nothing is decrypted; the push's own
 *  signed token is the only credential, and it names only the messages that push is about. */
internal object DeliveryAck {
  private val TOKEN = Regex("^\\d{1,12}\\.[\\d-]{1,1300}\\.[A-Za-z0-9_-]{20,100}$")
  private val UUID = Regex("^[0-9a-fA-F-]{36}$")

  internal const val CONNECT_MS = 3_000
  internal const val READ_MS = 3_000
  private val pool = Executors.newSingleThreadExecutor { r -> Thread(r, "pingup-ack").apply { isDaemon = true } }

  /** Never blocks the push thread: posted on its own thread, one retry when the network fails. */
  fun sendAsync(ctx: Context, to: String?, token: String?) {
    if (to == null || token == null || !UUID.matches(to) || !TOKEN.matches(token)) return
    val app = ctx.applicationContext
    pool.execute { if (!send(app, to, token)) send(app, to, token) }
  }

  /** Blocking; true when the server answered (any status: a refusal isn't retried). */
  internal fun send(ctx: Context, to: String?, token: String?): Boolean {
    if (to == null || token == null || !UUID.matches(to) || !TOKEN.matches(token)) return true
    val api = Notifier.settings(ctx).optString("apiUrl").trimEnd('/')
    if (!api.startsWith("https://") && !api.startsWith("http://")) return true
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL("$api/api/v1/relay/delivered").openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = CONNECT_MS
        readTimeout = READ_MS
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
      }
      conn.outputStream.use { it.write(JSONObject().put("u", to).put("k", token).toString().toByteArray()) }
      conn.responseCode
      true
    } catch (_: Exception) {
      // offline right now: the app's own receipt gives the ✓✓ when it next opens
      false
    } finally {
      conn?.disconnect()
    }
  }
}
