package app.pingup.notify

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutManager
import android.os.Build
import android.net.Uri
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONArray

/** Long-press the app icon: one shortcut per chosen chat (ids "chat:<chatId>"). Static ones live in res/xml/shortcuts.xml. */
object AppShortcuts {
  private const val PREFIX = "chat:"
  /** same name as the <share-target> in shortcuts.xml (plugins/withAppShortcuts.js) */
  private const val SHARE_CATEGORY = "app.pingup.category.SHARE_CHAT"

  private fun icon(context: Context): IconCompat {
    val id = context.resources.getIdentifier("shortcut_chat", "drawable", context.packageName)
    return IconCompat.createWithResource(context, if (id != 0) id else context.applicationInfo.icon)
  }

  /** json: [{ id, label, uri, launcher? }] (launcher false: Direct Share only); keep: chats whose pinned shortcuts may stay (others disabled; null: leave them). */
  fun sync(context: Context, json: String, keep: List<String>?) {
    val list = JSONArray(json)
    val shortcuts = (0 until list.length()).mapNotNull { i ->
      val o = list.optJSONObject(i) ?: return@mapNotNull null
      val chatId = o.optString("id")
      val uri = o.optString("uri")
      if (chatId.isEmpty() || !uri.startsWith("pingup://chat/")) return@mapNotNull null
      val label = o.optString("label").ifEmpty { "Chat" }
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(context.packageName)
      // every chat shortcut is also a Direct Share target in the share sheet
      val b = ShortcutInfoCompat.Builder(context, PREFIX + chatId)
        .setShortLabel(label.take(10).ifEmpty { "Chat" })
        .setLongLabel(label)
        .setIcon(icon(context))
        .setIntent(intent)
        .setRank(i)
        .setCategories(setOf(SHARE_CATEGORY))
        .setLongLived(true)
      if (o.has("launcher") && !o.optBoolean("launcher", true)) b.setExcludedFromSurfaces(ShortcutInfoCompat.SURFACE_LAUNCHER)
      b.build()
    }.take(ShortcutManagerCompat.getMaxShortcutCountPerActivity(context).coerceAtLeast(1))
    if (keep != null) {
      enable(context, keep.toSet())
      disableExcept(context, keep.toSet())
    }
    try {
      ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
    } catch (_: Exception) {
      // rate-limited or the launcher refused: next sync tries again
    }
  }

  /** A chat unlocked / unarchived again: its pinned shortcut works again. */
  private fun enable(context: Context, keep: Set<String>) {
    if (Build.VERSION.SDK_INT < 25) return
    try {
      val sm = context.getSystemService(ShortcutManager::class.java) ?: return
      val back = sm.pinnedShortcuts.filter { !it.isEnabled && it.id.startsWith(PREFIX) && it.id.removePrefix(PREFIX) in keep }.map { it.id }
      if (back.isNotEmpty()) sm.enableShortcuts(back)
    } catch (_: Exception) {}
  }

  /** Logout, chat locked / deleted / archived: chat shortcuts not in `keep` stop working (pinned ones grey out). */
  fun disableExcept(context: Context, keep: Set<String>) {
    try {
      val all = ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_PINNED or ShortcutManagerCompat.FLAG_MATCH_DYNAMIC)
      val gone = all.map { it.id }.filter { it.startsWith(PREFIX) && it.removePrefix(PREFIX) !in keep }.distinct()
      if (gone.isEmpty()) return
      // long-lived: also drops the copy Android caches for the share sheet
      ShortcutManagerCompat.removeLongLivedShortcuts(context, gone)
      ShortcutManagerCompat.disableShortcuts(context, gone, "This chat isn’t available")
    } catch (_: Exception) {}
  }
}
