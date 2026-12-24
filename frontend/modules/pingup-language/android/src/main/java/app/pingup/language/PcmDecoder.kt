package app.pingup.language

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.OutputStream
import java.nio.ByteOrder

/** Decodes a voice note (AAC/M4A, Opus, …) to 16 kHz mono 16-bit PCM and streams it to [out]. */
object PcmDecoder {
  const val RATE = 16000

  fun decode(path: String, out: OutputStream, cancelled: () -> Boolean) {
    val extractor = MediaExtractor()
    extractor.setDataSource(path)
    val track = (0 until extractor.trackCount).firstOrNull {
      extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
    } ?: throw IllegalArgumentException("no audio track")
    extractor.selectTrack(track)
    val format = extractor.getTrackFormat(track)
    val codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
    codec.configure(format, null, null, 0)
    codec.start()
    var inRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
    var float = false
    val resampler = Resampler(inRate)
    val info = MediaCodec.BufferInfo()
    var inputDone = false
    try {
      while (!cancelled()) {
        if (!inputDone) {
          val i = codec.dequeueInputBuffer(10_000)
          if (i >= 0) {
            val buf = codec.getInputBuffer(i)!!
            val n = extractor.readSampleData(buf, 0)
            if (n < 0) {
              codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              codec.queueInputBuffer(i, 0, n, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }
        val o = codec.dequeueOutputBuffer(info, 10_000)
        if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          val f = codec.outputFormat
          inRate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
          channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
          float = f.containsKey(MediaFormat.KEY_PCM_ENCODING) && f.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
          resampler.setRate(inRate)
        } else if (o >= 0) {
          val buf = codec.getOutputBuffer(o)!!.order(ByteOrder.LITTLE_ENDIAN)
          buf.position(info.offset)
          buf.limit(info.offset + info.size)
          // downmix each frame to one sample in [-1, 1]
          val frames = if (float) info.size / 4 / channels else info.size / 2 / channels
          val mono = FloatArray(frames)
          for (f in 0 until frames) {
            var sum = 0f
            for (c in 0 until channels) sum += if (float) buf.float else buf.short / 32768f
            mono[f] = sum / channels
          }
          codec.releaseOutputBuffer(o, false)
          val pcm = resampler.push(mono)
          if (pcm.isNotEmpty()) out.write(pcm)
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
        }
      }
    } finally {
      try { codec.stop() } catch (_: Exception) {}
      codec.release()
      extractor.release()
    }
  }

  /** Box-filter resampler to 16 kHz: averaging the input span of each output sample acts as a simple low-pass. */
  private class Resampler(private var rate: Int) {
    private var pos = 0.0
    private var acc = 0f
    private var count = 0

    fun setRate(r: Int) { rate = r }

    fun push(input: FloatArray): ByteArray {
      val step = rate.toDouble() / RATE
      val bytes = java.io.ByteArrayOutputStream(input.size)
      for (s in input) {
        acc += s
        count++
        pos += 1.0
        if (pos >= step) {
          val i = ((acc / count).coerceIn(-1f, 1f) * 32767).toInt()
          // input slower than 16 kHz: the sample repeats
          while (pos >= step) {
            pos -= step
            bytes.write(i and 0xff)
            bytes.write((i shr 8) and 0xff)
          }
          acc = 0f
          count = 0
        }
      }
      return bytes.toByteArray()
    }
  }
}
