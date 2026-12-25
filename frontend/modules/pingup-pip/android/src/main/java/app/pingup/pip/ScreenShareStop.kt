package app.pingup.pip

import android.content.Context
import android.media.projection.MediaProjection
import com.oney.WebRTCModule.MediaProjectionService

/** Ends a running screen share without JavaScript (PingUp was swiped away from Recents). */
object ScreenShareStop {
  @Volatile internal var projection: MediaProjection? = null

  @JvmStatic
  fun now(context: Context) {
    val p = projection
    projection = null
    // WebRTC hears of it like Android's own "Stop sharing"
    try { p?.stop() } catch (_: Exception) {}
    ScreenAudio.stop()
    try { MediaProjectionService.abort(context) } catch (_: Exception) {}
  }
}
