package app.pingup.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject

/** Draws the last snapshot JS saved (also after a reboot). Never message text. */
class PingUpWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = WidgetStore.render(context, manager, ids)
}

object WidgetStore {
  private const val PREFS = "pingup_widget"
  private const val KEY = "snapshot"
  private val ROWS = intArrayOf(R.id.row0, R.id.row1, R.id.row2, R.id.row3)
  private val INITIALS = intArrayOf(R.id.initial0, R.id.initial1, R.id.initial2, R.id.initial3)
  private val NAMES = intArrayOf(R.id.name0, R.id.name1, R.id.name2, R.id.name3)
  private val COUNTS = intArrayOf(R.id.count0, R.id.count1, R.id.count2, R.id.count3)
  private val ID_RE = Regex("^[A-Za-z0-9_-]{1,64}$")

  fun save(ctx: Context, json: String?) {
    val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
    if (json == null) p.remove(KEY) else p.putString(KEY, json)
    p.apply()
    val manager = AppWidgetManager.getInstance(ctx)
    render(ctx, manager, manager.getAppWidgetIds(ComponentName(ctx, PingUpWidgetProvider::class.java)))
  }

  private fun open(ctx: Context, uri: String?, code: Int): PendingIntent {
    val intent = (if (uri != null) Intent(Intent.ACTION_VIEW, Uri.parse(uri)) else ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: Intent())
      .setPackage(ctx.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(ctx, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun count(n: Int) = if (n > 99) "99+" else n.toString()

  fun render(ctx: Context, manager: AppWidgetManager, ids: IntArray) {
    if (ids.isEmpty()) return
    val raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
    val snap = try { raw?.let { JSONObject(it) } } catch (_: Exception) { null }
    val v = RemoteViews(ctx.packageName, R.layout.pingup_widget)
    v.setOnClickPendingIntent(R.id.header, open(ctx, null, 0))
    v.setOnClickPendingIntent(R.id.message, open(ctx, null, 1))
    for (r in ROWS) v.setViewVisibility(r, View.GONE)
    val mode = snap?.optString("mode") ?: "empty"
    val total = snap?.optInt("total", 0) ?: 0
    v.setTextViewText(R.id.total, if (mode != "empty" && total > 0) "${count(total)} unread" else "")
    val message: String? = when (mode) {
      "total" -> if (total > 0) "${count(total)} unread message${if (total == 1) "" else "s"}" else "No unread messages"
      "list" -> {
        val chats = snap?.optJSONArray("chats")
        var shown = 0
        for (i in 0 until minOf(ROWS.size, chats?.length() ?: 0)) {
          val c = chats!!.optJSONObject(i) ?: continue
          val id = c.optString("id")
          if (!ID_RE.matches(id)) continue
          val unread = c.optInt("unread", 0)
          v.setViewVisibility(ROWS[shown], View.VISIBLE)
          v.setTextViewText(INITIALS[shown], c.optString("initial", "#").take(2))
          v.setTextViewText(NAMES[shown], c.optString("name", "Chat").take(40))
          v.setViewVisibility(COUNTS[shown], if (unread > 0) View.VISIBLE else View.GONE)
          v.setTextViewText(COUNTS[shown], count(unread))
          v.setOnClickPendingIntent(ROWS[shown], open(ctx, "pingup://chat/$id", 10 + shown))
          shown++
        }
        if (shown == 0) "No chats yet" else null
      }
      else -> "Open PingUp"
    }
    v.setViewVisibility(R.id.message, if (message != null) View.VISIBLE else View.GONE)
    v.setViewVisibility(R.id.rows, if (message != null) View.GONE else View.VISIBLE)
    v.setTextViewText(R.id.message, message ?: "")
    manager.updateAppWidget(ids, v)
  }
}
