package app.pingup.notify

import android.app.Notification
import android.content.Context
import android.content.Intent
import org.json.JSONArray
import org.json.JSONObject

/** Unread counts for the launcher badge, per chat, kept while Vaanio is closed. The open app replaces them with its
 *  real counts; chats it lists in "skip" (muted, archived, locked) never count. */
object Badge {
  private const val PREFS = "pingup_badge"
  private const val K_COUNTS = "counts"
  private const val K_SKIP = "skip"
  private const val MAX = 9_999

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  private fun counts(ctx: Context): JSONObject =
    try { JSONObject(prefs(ctx).getString(K_COUNTS, null) ?: "{}") } catch (_: Exception) { JSONObject() }

  private fun skipped(ctx: Context, chatId: String): Boolean {
    val skip = try { JSONArray(prefs(ctx).getString(K_SKIP, "[]")) } catch (_: Exception) { JSONArray() }
    for (i in 0 until skip.length()) if (skip.optString(i) == chatId) return true
    return false
  }

  @Synchronized
  fun increment(ctx: Context, chatId: String) {
    if (skipped(ctx, chatId)) return
    val c = counts(ctx)
    c.put(chatId, (c.optInt(chatId, 0) + 1).coerceAtMost(MAX))
    prefs(ctx).edit().putString(K_COUNTS, c.toString()).apply()
    samsung(ctx, total(c))
  }

  private fun total(c: JSONObject): Int {
    var n = 0
    for (k in c.keys()) n += c.optInt(k, 0).coerceAtLeast(0)
    return n.coerceAtMost(MAX)
  }

  fun count(ctx: Context, chatId: String): Int = counts(ctx).optInt(chatId, 0).coerceIn(0, MAX)

  @Synchronized
  fun clear(ctx: Context, chatId: String) {
    val c = counts(ctx)
    if (!c.has(chatId)) return
    c.remove(chatId)
    prefs(ctx).edit().putString(K_COUNTS, c.toString()).apply()
    samsung(ctx, total(c))
  }

  /** a message counted here was deleted for everyone / disappeared */
  @Synchronized
  fun decrement(ctx: Context, chatId: String) {
    val c = counts(ctx)
    val n = c.optInt(chatId, 0)
    if (n <= 0) return
    if (n == 1) c.remove(chatId) else c.put(chatId, n - 1)
    prefs(ctx).edit().putString(K_COUNTS, c.toString()).apply()
    samsung(ctx, total(c))
  }

  /** From the open app: { counts: { chatId: n }, skip: [chatId] } (both empty after logout). */
  @Synchronized
  fun replace(ctx: Context, json: String) {
    val s = try { JSONObject(json) } catch (_: Exception) { return }
    val c = JSONObject()
    val given = s.optJSONObject("counts") ?: JSONObject()
    for (k in given.keys()) {
      val n = given.optInt(k, 0)
      if (k.length <= 64 && n > 0) c.put(k, n.coerceAtMost(MAX))
    }
    val skip = JSONArray()
    val list = s.optJSONArray("skip") ?: JSONArray()
    for (i in 0 until minOf(list.length(), 500)) skip.put(list.optString(i))
    prefs(ctx).edit().putString(K_COUNTS, c.toString()).putString(K_SKIP, skip.toString()).apply()
    samsung(ctx, total(c))
  }

  /** Samsung launchers (older One UI) also take the total from their badge broadcast; newer ones use setNumber. */
  private fun samsung(ctx: Context, total: Int) {
    if (Caps.badgeMode() != "samsung") return
    try {
      val launcher = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.component?.className ?: return
      ctx.sendBroadcast(Intent("android.intent.action.BADGE_COUNT_UPDATE")
        .putExtra("badge_count", total)
        .putExtra("badge_count_package_name", ctx.packageName)
        .putExtra("badge_count_class_name", launcher))
    } catch (_: Throwable) {
      // a launcher without it: the notifications' numbers still show
    }
  }

  /** Xiaomi launchers (MIUI / HyperOS) read the badge number from their own field, not setNumber. */
  fun applyMiui(n: Notification, count: Int) {
    if (Caps.badgeMode() != "miui") return
    try {
      val field = n.javaClass.getDeclaredField("extraNotification")
      field.isAccessible = true
      val extra = field.get(n) ?: return
      extra.javaClass.getDeclaredMethod("setMessageCount", Int::class.javaPrimitiveType).invoke(extra, count)
    } catch (_: Throwable) {
      // not MIUI, or it changed: the badge shows the notification count instead
    }
  }
}
