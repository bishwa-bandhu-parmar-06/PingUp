package app.pingup.pip

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Process
import androidx.annotation.RequiresApi
import org.webrtc.audio.PingUpMicHook
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** "Screen and audio": what the phone plays (Android 10+) is added to the call's microphone sound.
 *  The other person's voice is never captured: calls play as voice communication, not media. */
object ScreenAudio {
  @Volatile var hooked = false
    private set
  /** samples per second of the call's microphone (mono), learned from its 10 ms buffers */
  @Volatile private var micRate = 0
  @Volatile private var mix = false
  @Volatile private var micMuted = false
  @Volatile private var capture: Capture? = null

  /** the buffer sent isn't only the microphone right now (captions then get theirs from here) */
  val changing: Boolean get() = mix || micMuted

  internal fun install() {
    hooked = PingUpMicHook.install { buffer, bytes -> onMic(buffer, bytes) }
  }

  fun update(mixing: Boolean, muted: Boolean) {
    // muting first: the microphone is never heard in between
    if (muted) micMuted = true
    mix = mixing
    micMuted = muted
  }

  /** WebRTC's audio thread, every 10 ms: must not block. */
  private fun onMic(buffer: ByteBuffer, bytes: Int) {
    val n = bytes / 2
    micRate = n * 100
    if (!changing) return
    val b = buffer.duplicate().order(ByteOrder.nativeOrder())
    b.clear()
    try {
      if (micMuted) {
        for (i in 0 until n) b.putShort(i * 2, 0)
      } else {
        val mic = ByteArray(bytes)
        b.get(mic)
        AudioTap.feed(mic, micRate, 1)
      }
      val c = capture
      if (mix && c != null && c.rate == micRate) c.addTo(b, n)
    } catch (_: Throwable) {
      // whatever went wrong, a muted microphone stays muted
      if (micMuted) for (i in 0 until n) b.putShort(i * 2, 0)
    }
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  fun start(projection: MediaProjection): Boolean {
    stop()
    if (!hooked) return false
    val rate = if (micRate > 0) micRate else 48_000
    val c = try { Capture(open(projection, rate) ?: return false, rate) } catch (_: Exception) { return false }
    capture = c
    c.start()
    return true
  }

  fun stop() {
    capture?.close()
    capture = null
  }

  // a call always has the microphone permission
  @SuppressLint("MissingPermission")
  @RequiresApi(Build.VERSION_CODES.Q)
  private fun open(projection: MediaProjection, rate: Int): AudioRecord? {
    val config = AudioPlaybackCaptureConfiguration.Builder(projection)
      .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
      .addMatchingUsage(AudioAttributes.USAGE_GAME)
      .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
      .build()
    val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
    val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    val r = AudioRecord.Builder().setAudioFormat(format).setBufferSizeInBytes(maxOf(min * 2, rate / 5)).setAudioPlaybackCaptureConfig(config).build()
    if (r.state == AudioRecord.STATE_INITIALIZED) {
      r.startRecording()
      if (r.recordingState == AudioRecord.RECORDSTATE_RECORDING) return r
    }
    r.release()
    return null
  }

  /** Reads the phone's sound on its own thread into a small ring the audio thread takes from. */
  private class Capture(private val record: AudioRecord, val rate: Int) {
    private val ring = ShortArray(rate * 3 / 10)
    private var head = 0
    private var size = 0
    /** a short head start, so small timing differences don't crackle */
    private var primed = false
    @Volatile private var open = true
    private val thread = Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
      val chunk = ShortArray(rate / 100)
      try {
        while (open) {
          val n = record.read(chunk, 0, chunk.size)
          if (n < 0) break
          put(chunk, n)
        }
      } catch (_: Exception) {
      } finally {
        try { record.stop() } catch (_: Exception) {}
        record.release()
      }
    }, "pingup-screen-audio").apply { isDaemon = true }

    fun start() = thread.start()
    fun close() { open = false }

    @Synchronized private fun put(s: ShortArray, n: Int) {
      for (i in 0 until n) {
        ring[(head + size) % ring.size] = s[i]
        // full: the oldest sound goes, so the delay stays short
        if (size < ring.size) size++ else head = (head + 1) % ring.size
      }
      if (size >= rate / 25) primed = true
    }

    @Synchronized fun addTo(b: ByteBuffer, n: Int) {
      if (!primed) return
      if (size < n) { primed = false; return }
      for (i in 0 until n) {
        val sum = b.getShort(i * 2) + ring[head]
        head = (head + 1) % ring.size
        size--
        b.putShort(i * 2, sum.coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort())
      }
    }
  }
}
