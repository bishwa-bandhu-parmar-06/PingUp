package app.pingup.language

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import expo.modules.kotlin.Promise

/** Voice note → text with the phone's on-device recognizer, fed from the decoded file (Android 13+). Audio never
 *  leaves the phone: only the on-device recognizer is used, and the file goes in through a pipe, not the mic. */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
class Transcriber(private val context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private var job: Job? = null

  private inner class Job(val promise: Promise) {
    var recognizer: SpeechRecognizer? = null
    var read: ParcelFileDescriptor? = null
    var write: ParcelFileDescriptor? = null
    val segments = mutableListOf<String>()
    var partial = ""
    @Volatile var done = false

    fun text() = (segments + listOfNotNull(partial.ifBlank { null })).joinToString(" ").replace(Regex("\\s+"), " ").trim()

    fun finish(error: Pair<String, String>? = null) {
      if (done) return
      done = true
      main.removeCallbacksAndMessages(this)
      try { recognizer?.destroy() } catch (_: Exception) {}
      try { write?.close() } catch (_: Exception) {}
      try { read?.close() } catch (_: Exception) {}
      if (job === this) job = null
      if (error != null) promise.reject(error.first, error.second, null) else promise.resolve(text())
    }
  }

  fun intent(lang: String) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
  }

  @Suppress("DEPRECATION")
  fun onDeviceAvailable() = SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

  @Suppress("DEPRECATION")
  @SuppressLint("MissingPermission")
  fun start(path: String, lang: String, durationMs: Long, promise: Promise) {
    if (job != null) return promise.reject("ERR_BUSY", "Another voice message is being transcribed", null)
    if (!onDeviceAvailable()) return promise.reject("ERR_NO_ON_DEVICE", "No on-device speech recognition on this phone", null)
    val j = Job(promise)
    job = j
    try {
      val pipe = ParcelFileDescriptor.createPipe()
      j.read = pipe[0]
      j.write = pipe[1]
      val rec = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
      j.recognizer = rec
      rec.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
        override fun onPartialResults(b: Bundle?) { first(b)?.let { j.partial = it } }
        override fun onSegmentResults(b: Bundle) {
          first(b)?.takeIf { it.isNotBlank() }?.let { j.segments += it }
          j.partial = ""
        }
        override fun onEndOfSegmentedSession() = j.finish()
        override fun onResults(b: Bundle?) {
          first(b)?.takeIf { it.isNotBlank() }?.let { j.segments += it }
          j.partial = ""
          j.finish()
        }
        override fun onError(error: Int) {
          when (error) {
            // silence or nothing recognised: whatever was heard so far (maybe nothing)
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> j.finish()
            SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> j.finish("ERR_LANGUAGE_UNAVAILABLE" to "The language pack isn't downloaded")
            SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> j.finish("ERR_LANGUAGE_NOT_SUPPORTED" to "This language isn't supported on this phone")
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> j.finish("ERR_PERMISSION" to "Microphone permission is needed for speech recognition")
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> j.finish("ERR_BUSY" to "The speech recognizer is busy")
            else -> if (j.text().isNotEmpty()) j.finish() else j.finish("ERR_RECOGNITION" to "Speech recognition failed ($error)")
          }
        }
      })
      rec.startListening(intent(lang).apply {
        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, PcmDecoder.RATE)
        // one session for the whole file: it ends when the audio does
        putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
        putExtra(RecognizerIntent.EXTRA_MASK_OFFENSIVE_WORDS, false)
      })
      val writer = Thread {
        try {
          ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { out -> PcmDecoder.decode(path, out) { j.done } }
        } catch (e: Exception) {
          if (!j.done) main.post { if (j.text().isEmpty()) j.finish("ERR_DECODE" to (e.message ?: "Couldn't read the voice message")) }
        }
      }
      writer.isDaemon = true
      writer.start()
      // a recognizer that never answers still ends: generous for slow phones
      main.postAtTime({
        try { j.recognizer?.stopListening() } catch (_: Exception) {}
        main.postAtTime({ j.finish() }, j, android.os.SystemClock.uptimeMillis() + 3000)
      }, j, android.os.SystemClock.uptimeMillis() + durationMs * 3 + 30_000)
    } catch (e: Exception) {
      j.finish("ERR_RECOGNITION" to (e.message ?: "Couldn't start speech recognition"))
    }
  }

  fun cancel() {
    val j = job ?: return
    try { j.recognizer?.cancel() } catch (_: Exception) {}
    j.finish("ERR_CANCELLED" to "Cancelled")
  }

  /** Installed / downloadable on-device languages for [lang]'s recognizer. */
  @Suppress("DEPRECATION")
  fun support(lang: String, promise: Promise) {
    if (!onDeviceAvailable()) return promise.resolve(mapOf("onDevice" to false))
    val rec = try { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) } catch (e: Exception) {
      return promise.resolve(mapOf("onDevice" to false))
    }
    var answered = false
    fun answer(v: Map<String, Any>) {
      if (answered) return
      answered = true
      try { rec.destroy() } catch (_: Exception) {}
      promise.resolve(v)
    }
    rec.checkRecognitionSupport(intent(lang), context.mainExecutor, object : android.speech.RecognitionSupportCallback {
      override fun onSupportResult(s: android.speech.RecognitionSupport) = answer(mapOf(
        "onDevice" to true,
        "installed" to s.installedOnDeviceLanguages,
        "pending" to s.pendingOnDeviceLanguages,
        "supported" to s.supportedOnDeviceLanguages,
      ))
      // the service can't say: assume it may work and let a transcription attempt tell
      override fun onError(error: Int) = answer(mapOf("onDevice" to true, "unknown" to true))
    })
    main.postDelayed({ answer(mapOf("onDevice" to true, "unknown" to true)) }, 5000)
  }

  /** Asks the recognizer to fetch [lang]'s pack (may show a system prompt). */
  @Suppress("DEPRECATION")
  fun download(lang: String, promise: Promise) {
    if (!onDeviceAvailable()) return promise.resolve("unavailable")
    val rec = try { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) } catch (e: Exception) {
      return promise.resolve("unavailable")
    }
    if (Build.VERSION.SDK_INT >= 34) {
      var answered = false
      fun answer(v: String) {
        if (answered) return
        answered = true
        try { rec.destroy() } catch (_: Exception) {}
        promise.resolve(v)
      }
      rec.triggerModelDownload(intent(lang), context.mainExecutor, object : android.speech.ModelDownloadListener {
        override fun onProgress(completedPercent: Int) {}
        override fun onSuccess() = answer("ready")
        override fun onScheduled() = answer("scheduled")
        override fun onError(error: Int) = answer("failed")
      })
      // a long download keeps going in the background; the caller re-checks support later
      main.postDelayed({ answer("started") }, 8000)
    } else {
      rec.triggerModelDownload(intent(lang))
      main.postDelayed({ try { rec.destroy() } catch (_: Exception) {} }, 8000)
      promise.resolve("started")
    }
  }

  private fun first(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
}
