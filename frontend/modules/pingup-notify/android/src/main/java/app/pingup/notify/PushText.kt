package app.pingup.notify

import android.content.Context

/** Push texts in the app language, built from the push type (string resources).
 *  The server's English h / b is only the fallback for types or kinds this build doesn't know. */
object PushText {
  /** message.service's plaintext kinds; relay pushes carry none ("New message") */
  fun messageBody(ctx: Context, kind: String?, server: String): String = when (kind) {
    "text" -> ctx.getString(R.string.pingup_push_new_message)
    "image" -> ctx.getString(R.string.pingup_push_photo)
    "video" -> ctx.getString(R.string.pingup_push_video)
    "audio", "voice" -> ctx.getString(R.string.pingup_push_voice)
    "document" -> ctx.getString(R.string.pingup_push_document)
    "poll" -> ctx.getString(R.string.pingup_push_poll)
    null, "" -> if (server.isEmpty() || server == "New message") ctx.getString(R.string.pingup_push_new_message) else server
    else -> ctx.getString(R.string.pingup_push_new_message)
  }

  fun body(ctx: Context, type: String, d: Map<String, String>, server: String): String = when (type) {
    "reaction" -> ctx.getString(R.string.pingup_push_reacted_message)
    "call_event" -> when (d["kind"]) {
      "invited" -> ctx.getString(R.string.pingup_push_event_invited)
      "updated" -> ctx.getString(R.string.pingup_push_event_updated)
      "cancelled" -> ctx.getString(R.string.pingup_push_event_cancelled)
      "removed" -> ctx.getString(R.string.pingup_push_event_removed)
      else -> server
    }
    "status_mention" -> ctx.getString(R.string.pingup_push_status_mention)
    // the emoji comes with newer servers; without it the server text stays
    "status_reaction" -> d["emoji"]?.takeIf { it.isNotEmpty() && it.length <= 16 }
      ?.let { ctx.getString(R.string.pingup_push_status_reaction, it) } ?: server
    "message_request" -> ctx.getString(R.string.pingup_push_request_body)
    else -> server
  }

  fun requestsTitle(ctx: Context) = ctx.getString(R.string.pingup_push_requests_title)
}
