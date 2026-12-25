package app.pingup.pip

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.OrientationEventListener
import com.facebook.react.bridge.ReactContext
import com.oney.WebRTCModule.AbstractVideoCaptureController
import com.oney.WebRTCModule.WebRTCModule
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SurfaceTextureHelper

/** Helps react-native-webrtc's screen share: the phone's sound, and a picture that keeps coming while nothing moves. */
class PingUpScreenModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var keepAlive: Runnable? = null
  /** its rotation sensor stays on after a normal stop (react-native-webrtc turns it off only when Android ends the share) */
  private var rotation: OrientationEventListener? = null

  private class Source(val capturer: ScreenCapturerAndroid, val helper: SurfaceTextureHelper, val rotation: OrientationEventListener?)

  /** react-native-webrtc keeps the capture private (names kept in consumer-rules.pro) */
  private fun source(trackId: String): Source? = try {
    val rtc = (appContext.reactContext as? ReactContext)?.getNativeModule(WebRTCModule::class.java)
    val media = rtc?.let { field(it, "getUserMediaImpl") }
    val track = media?.let { (field(it, "tracks") as? Map<*, *>)?.get(trackId) }
    val controller = track?.let { field(it, "videoCaptureController") as? AbstractVideoCaptureController }
    val capturer = controller?.videoCapturer as? ScreenCapturerAndroid
    val helper = track?.let { field(it, "surfaceTextureHelper") as? SurfaceTextureHelper }
    if (capturer != null && helper != null) Source(capturer, helper, rotationOf(controller)) else null
  } catch (_: Exception) {
    null
  }

  private fun rotationOf(controller: Any): OrientationEventListener? =
    try { field(controller, "orientationListener") as? OrientationEventListener } catch (_: Exception) { null }

  private fun field(o: Any, name: String): Any? = o.javaClass.getDeclaredField(name).apply { isAccessible = true }.get(o)

  /** Android sends a picture only when the screen changes: a still screen would stay black for someone whose
   *  first picture was lost, so the last one is sent again. */
  private fun keepAlive(s: Source) {
    var last = -1L
    keepAlive = object : Runnable {
      override fun run() {
        val n = s.capturer.numCapturedFrames
        if (n > 0 && n == last) s.helper.forceFrame()
        last = n
        main.postDelayed(this, FRAME_CHECK_MS)
      }
    }.also { main.postDelayed(it, FRAME_CHECK_MS) }
  }

  private fun stopAll() {
    keepAlive?.let { main.removeCallbacks(it) }
    keepAlive = null
    rotation?.disable()
    rotation = null
    ScreenShareStop.projection = null
    ScreenAudio.stop()
  }

  override fun definition() = ModuleDefinition {
    Name("PingUpScreen")

    Function("audioSupported") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && ScreenAudio.hooked }

    /** after getDisplayMedia: true when the phone's sound is being captured too */
    AsyncFunction("start") { trackId: String, audio: Boolean ->
      stopAll()
      val s = source(trackId)
      if (s != null) keepAlive(s)
      rotation = s?.rotation
      // the same permission as the screen: Android 14+ allows only one capture per consent
      val projection = s?.capturer?.mediaProjection
      ScreenShareStop.projection = projection
      audio && projection != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && ScreenAudio.start(projection)
    }

    Function("update") { mix: Boolean, micMuted: Boolean -> ScreenAudio.update(mix, micMuted) }
    Function("stop") { stopAll() }

    OnDestroy {
      stopAll()
      ScreenAudio.update(false, false)
    }
  }

  companion object { private const val FRAME_CHECK_MS = 700L }
}
