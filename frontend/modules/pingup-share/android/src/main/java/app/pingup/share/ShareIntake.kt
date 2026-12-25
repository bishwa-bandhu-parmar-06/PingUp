package app.pingup.share

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.util.UUID

/** Copies what another app shared into PingUp's cache at once (the read grant ends with the activity). */
object ShareIntake {
  const val MAX_BYTES = 32L * 1024 * 1024
  const val MAX_FILES = 30
  private const val DIR = "share-in"
  private const val ANY = "application/octet-stream"

  data class Item(val uri: String, val name: String, val mimeType: String, val size: Long)
  data class Skipped(val name: String, val reason: String)
  /** shortcutId: the Direct Share target tapped ("chat:<id>"), if any */
  data class Share(val id: String, val text: String?, val subject: String?, val files: List<Item>, val skipped: List<Skipped>, val shortcutId: String? = null)

  fun isShare(intent: Intent?) = intent?.action == Intent.ACTION_SEND || intent?.action == Intent.ACTION_SEND_MULTIPLE

  /** Our own providers (FileProvider etc.): another app must not make us read our private files. */
  fun isOwnUri(ctx: Context, uri: Uri): Boolean {
    val auth = uri.authority?.substringAfterLast('@')?.lowercase() ?: return true
    if (auth.startsWith(ctx.packageName.lowercase())) return true
    val info = try { ctx.packageManager.resolveContentProvider(auth, 0) } catch (_: Exception) { null }
    return info?.packageName == ctx.packageName
  }

  /** Callers allowed to preselect a chat: the system sharesheet (Direct Share). */
  private val SHARESHEETS = setOf("android", "com.android.intentresolver", "com.google.android.intentresolver", "com.samsung.android.app.sharelive")
  fun fromSharesheet(referrer: String?) = referrer != null && referrer in SHARESHEETS

  /** The file's type: what its app says, else from its name. Apps and programs are refused later (shareCore.ts). */
  private fun typeOf(given: String?, sent: String?, name: String): String {
    val known = listOf(given, sent).firstOrNull { !it.isNullOrBlank() && !it.contains('*') && it.lowercase() != ANY }
    val ext = name.substringAfterLast('.', "").lowercase()
    return (known ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: ANY).lowercase()
  }
  /** The name people see: any language, no path or control characters. */
  private fun shownName(raw: String, stored: String): String {
    val clean = raw.substringAfterLast('/').replace(Regex("[\\p{Cntrl}\\\\]"), "").trim()
    if (clean.isEmpty() || clean == "file" || clean == "." || clean == "..") return stored
    // a long name keeps its ending
    return if (clean.length <= 120) clean else clean.take(100) + clean.takeLast(20)
  }

  @Suppress("DEPRECATION")
  private fun streams(intent: Intent): List<Uri> {
    val out = mutableListOf<Uri>()
    if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
      val list = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
      list?.let { out.addAll(it) }
    } else {
      val one = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableExtra(Intent.EXTRA_STREAM)
      one?.let { out.add(it) }
    }
    // some apps only fill ClipData
    if (out.isEmpty()) intent.clipData?.let { c -> for (i in 0 until c.itemCount) c.getItemAt(i).uri?.let { out.add(it) } }
    return out.distinct()
  }

  private fun safeName(raw: String?, mime: String): String {
    val base = (raw ?: "").substringAfterLast('/').replace(Regex("[^A-Za-z0-9._ -]"), "_").trim().take(80)
    if (base.isNotEmpty() && base != "." && base != "..") return base
    val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "bin"
    return "shared.$ext"
  }

  /** Reads one share (on a background thread). Only content:// is read, never file:// paths of other apps. */
  /** sheet: launched by the system sharesheet; only then may EXTRA_SHORTCUT_ID preselect a chat. */
  fun read(ctx: Context, intent: Intent, sheet: Boolean = false): Share {
    val resolver = ctx.contentResolver
    val id = UUID.randomUUID().toString()
    val dir = File(File(ctx.cacheDir, DIR), id).apply { mkdirs() }
    val files = mutableListOf<Item>()
    val skipped = mutableListOf<Skipped>()
    var rejected = false
    for (uri in streams(intent).take(MAX_FILES)) {
      var name = "file"
      try {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) { rejected = true; skipped.add(Skipped(name, "unsupported")); continue }
        if (isOwnUri(ctx, uri)) { rejected = true; skipped.add(Skipped(name, "unsupported")); continue }
        var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
          if (c.moveToFirst()) {
            c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = c.getString(it) ?: name }
            c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !c.isNull(it) }?.let { size = c.getLong(it) }
          }
        }
        val mime = typeOf(resolver.getType(uri), intent.type, name)
        if (size > MAX_BYTES) { skipped.add(Skipped(name, "size")); continue }
        val dest = File(dir, "${files.size}_${safeName(name, mime)}")
        var written = 0L
        var tooBig = false
        resolver.openInputStream(uri)?.use { input ->
          dest.outputStream().use { out ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              val n = input.read(buf)
              if (n < 0) break
              written += n
              if (written > MAX_BYTES) { tooBig = true; break }
              out.write(buf, 0, n)
            }
          }
        } ?: run { skipped.add(Skipped(name, "unreadable")); return@run }
        if (tooBig) { dest.delete(); skipped.add(Skipped(name, "size")); continue }
        if (!dest.exists()) continue
        files.add(Item(Uri.fromFile(dest).toString(), shownName(name, safeName(name, mime)), mime, written))
      } catch (_: Exception) {
        skipped.add(Skipped(name, "unreadable"))
      }
    }
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.take(65_536)
    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.take(1_000)
    val shortcut = intent.getStringExtra(Intent.EXTRA_SHORTCUT_ID)?.takeIf { it.length <= 80 && sheet && !rejected }
    return Share(id, text, subject, files, skipped, shortcut)
  }

  /** Old shares only: their messages copied the files into PingUp's media store long ago. */
  fun prune(ctx: Context, keep: String?, olderThanMs: Long) {
    val cutoff = System.currentTimeMillis() - olderThanMs
    File(ctx.cacheDir, DIR).listFiles()?.forEach { d -> if (d.name != keep && d.lastModified() < cutoff) d.deleteRecursively() }
  }

  /** Deletes copied files (all, or one share's). */
  fun clear(ctx: Context, id: String? = null) {
    val root = File(ctx.cacheDir, DIR)
    val target = if (id != null && Regex("^[0-9a-f-]{36}$").matches(id)) File(root, id) else root
    target.deleteRecursively()
  }
}
