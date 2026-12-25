package app.pingup.notify

import android.os.Bundle

/** Events from native call code to JavaScript; null while no JavaScript is running. */
internal object CallEvents {
  @Volatile var sink: ((String, Bundle) -> Unit)? = null

  val jsAlive: Boolean get() = sink != null

  fun emit(name: String, data: Bundle) {
    try {
      sink?.invoke(name, data)
    } catch (_: Exception) {
      // JavaScript is restarting: the event is dropped
    }
  }
}
