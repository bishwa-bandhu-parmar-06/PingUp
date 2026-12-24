package app.pingup.notify

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import org.json.JSONObject

/** A message push while PingUp is closed: +1 on the home-screen widget. Writes pingup-widget's own snapshot
 *  format (WidgetStore: prefs "pingup_widget", key "snapshot"); the next snapshot from JS replaces it. */
object WidgetBump {
  private const val PREFS = "pingup_widget"
  private const val KEY = "snapshot"
  private const val PROVIDER = "app.pingup.widget.PingUpWidgetProvider"

  fun message(ctx: Context, chatId: String) {
    val component = ComponentName(ctx.packageName, PROVIDER)
    val ids = try { AppWidgetManager.getInstance(ctx).getAppWidgetIds(component) } catch (_: Exception) { null }
    if (ids == null || ids.isEmpty()) return
    synchronized(this) {
      val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val snap = try { prefs.getString(KEY, null)?.let { JSONObject(it) } } catch (_: Exception) { null } ?: return
      val mode = snap.optString("mode")
      if (mode != "list" && mode != "total") return
      // archived chats don't count (locked ones are checked by the caller)
      val skip = snap.optJSONArray("skip")
      if (skip != null) for (i in 0 until skip.length()) if (skip.optString(i) == chatId) return
      // App lock ("total"): only the number changes
      val chats = if (mode == "list") snap.optJSONArray("chats") else null
      if (chats != null) for (i in 0 until chats.length()) {
        val row = chats.optJSONObject(i) ?: continue
        if (row.optString("id") == chatId) { row.put("unread", row.optInt("unread", 0) + 1); break }
      }
      snap.put("total", snap.optInt("total", 0) + 1)
      prefs.edit().putString(KEY, snap.toString()).commit()
    }
    val update = Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE).setComponent(component)
      .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
    ctx.sendBroadcast(update)
  }
}
