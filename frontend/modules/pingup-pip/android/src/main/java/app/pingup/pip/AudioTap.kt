package app.pingup.pip

import android.app.Application
import com.oney.WebRTCModule.WebRTCModuleOptions
import org.webrtc.audio.JavaAudioDeviceModule

/** The call's microphone samples, as WebRTC records them. Live captions read these instead of opening the
 *  microphone a second time (Android gives a second capture silence while a call has the mic). */
object AudioTap {
  fun interface Sink { fun onSamples(data: ByteArray, sampleRate: Int, channels: Int) }

  @Volatile private var sink: Sink? = null
  @Volatile var installed = false
    private set
  @Volatile var lastRate = 0
    private set

  fun listen(s: Sink?) { sink = s }

  /** the microphone alone, while a shared screen's sound is being added to it */
  internal fun feed(data: ByteArray, rate: Int, channels: Int) { sink?.onSamples(data, rate, channels) }

  internal fun install(app: Application) {
    val options = WebRTCModuleOptions.getInstance()
    // someone else already built the audio module: leave theirs alone (captions then fall back)
    if (options.audioDeviceModule != null) return
    options.audioDeviceModule = JavaAudioDeviceModule.builder(app)
      .setEnableVolumeLogger(false)
      .setSamplesReadyCallback { s ->
        lastRate = s.sampleRate
        // 16-bit PCM only (WebRTC's default); runs on WebRTC's audio thread, so the sink must not block
        if (!ScreenAudio.changing && s.audioFormat == android.media.AudioFormat.ENCODING_PCM_16BIT) sink?.onSamples(s.data, s.sampleRate, s.channelCount)
      }
      .createAudioDeviceModule()
    installed = true
  }
}
