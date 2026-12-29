package app.pingup.pip

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.io.OutputStream
import java.util.Locale
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

/** Live captions of MY speech, on this phone only (createOnDeviceSpeechRecognizer: audio never leaves the phone).
 *  Android 13+: the recognizer reads the call's own mic samples (AudioTap) through a pipe. Android 12: it opens the
 *  mic itself, which many phones silence while the call has it, so errors are reported, not hidden. */
class PingUpCaptionsModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var running = false
  private var language = Locale.getDefault().toLanguageTag()
  // installed languages it may switch between (Android 14+), and the one heard last
  private var allowed: List<String> = emptyList()
  private var heard: String? = null
  private var feed: Feed? = null
  private var failures = 0

  private val context: Context? get() = appContext.reactContext

  private fun onDevice(c: Context?) = c != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(c)
  private fun canFeed() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && AudioTap.installed

  /** Pipes the tapped mic samples into the recognizer on its own thread, so WebRTC's audio thread never waits. */
  private class Feed(val rate: Int) {
    private val queue = ArrayBlockingQueue<ByteArray>(64)
    val pipe: Array<ParcelFileDescriptor> = ParcelFileDescriptor.createPipe()
    private val out: OutputStream = ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])
    @Volatile private var open = true
    private val thread = Thread({
      try {
        while (open) queue.poll(200, TimeUnit.MILLISECONDS)?.let { out.write(it) }
      } catch (_: IOException) {
        // the recognizer closed its end
      } catch (_: InterruptedException) {
      } finally {
        try { out.close() } catch (_: IOException) {}
      }
    }, "pingup-captions-feed").apply { isDaemon = true; start() }

    fun push(data: ByteArray, channels: Int) {
      // mono for the recognizer: keep the first channel
      val mono = if (channels <= 1) data else ByteArray(data.size / channels).also { m ->
        var o = 0
        var i = 0
        while (i + 1 < data.size && o + 1 < m.size) { m[o] = data[i]; m[o + 1] = data[i + 1]; o += 2; i += 2 * channels }
      }
      if (open) queue.offer(mono) // full queue: drop rather than block the call's audio
    }

    fun close() {
      open = false
      thread.interrupt()
      try { pipe[0].close() } catch (_: IOException) {}
    }
  }

  private fun intent(f: Feed?): Intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
    if (allowed.size > 1 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      // Hindi and English (and the app's language) in one call: it follows whichever is spoken
      putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION, true)
      putStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES, ArrayList(allowed))
      putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, RecognizerIntent.LANGUAGE_SWITCH_BALANCED)
      putStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES, ArrayList(allowed))
    }
    if (f != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, f.pipe[0])
      putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
      putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
      putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, f.rate)
    }
  }

  private val listener = object : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) { failures = 0 }
    override fun onBeginningOfSpeech() {}
    override fun onRmsChanged(rmsdB: Float) {}
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() {}
    override fun onPartialResults(partial: Bundle?) { emit(partial, false) }
    override fun onResults(results: Bundle?) {
      emit(results, true)
      next(0)
    }
    override fun onError(error: Int) {
      if (!running) return
      when (error) {
        // nothing said: listen again
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> next(100)
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> next(800)
        else -> {
          failures += 1
          // a passing error retries a few times; then the app is told and captions stop
          if (failures <= 3 && error != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS && error != 12 && error != 13) next(1000L * failures)
          else {
            sendEvent("onCaptionError", mapOf("code" to errorName(error)))
            stopAll()
          }
        }
      }
    }
    override fun onEvent(eventType: Int, params: Bundle?) {}
    override fun onLanguageDetection(results: Bundle) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        results.getString(SpeechRecognizer.DETECTED_LANGUAGE)?.takeIf { it.isNotBlank() }?.let { heard = it }
      }
    }
  }

  private fun emit(b: Bundle?, final: Boolean) {
    val text = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
    if (text.isNotEmpty()) sendEvent("onCaption", mapOf("text" to text, "final" to final, "lang" to (heard ?: language)))
  }

  private fun errorName(e: Int) = when (e) {
    SpeechRecognizer.ERROR_AUDIO -> "audio"
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
    12, 13 -> "language"
    SpeechRecognizer.ERROR_CLIENT, SpeechRecognizer.ERROR_SERVER -> "service"
    else -> "error_$e"
  }

  /** one utterance per session: start the next one */
  private fun next(delay: Long) {
    main.postDelayed({ if (running) listenOnce() }, delay)
  }

  private fun listenOnce() {
    val c = context ?: return
    val r = recognizer ?: SpeechRecognizer.createOnDeviceSpeechRecognizer(c).also { it.setRecognitionListener(listener); recognizer = it }
    feed?.close()
    feed = null
    val rate = AudioTap.lastRate
    val f = if (canFeed() && rate > 0) Feed(rate) else null
    feed = f
    AudioTap.listen(f?.let { ff -> AudioTap.Sink { data, sr, ch -> if (sr == ff.rate) ff.push(data, ch) } })
    try {
      r.startListening(intent(f))
    } catch (e: Exception) {
      sendEvent("onCaptionError", mapOf("code" to "service"))
      stopAll()
    }
  }

  private fun stopAll() {
    running = false
    main.removeCallbacksAndMessages(null)
    AudioTap.listen(null)
    feed?.close()
    feed = null
    recognizer?.let { try { it.cancel(); it.destroy() } catch (_: Exception) {} }
    recognizer = null
  }

  /** The language to use: the first wanted one installed for on-device use (the app's language, then en-IN / hi-IN,
   *  then the phone's), else what is there. A wanted one not installed starts downloading for next time. */
  private fun pickLanguage(c: Context, spoken: List<String>, then: (String) -> Unit) {
    val device = Locale.getDefault().toLanguageTag()
    allowed = emptyList()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return then(spoken.firstOrNull() ?: device)
    val probe = SpeechRecognizer.createOnDeviceSpeechRecognizer(c)
    try {
      probe.checkRecognitionSupport(intent(null), java.util.concurrent.Executor { main.post(it) }, object : RecognitionSupportCallback {
        override fun onSupportResult(s: RecognitionSupport) {
          probe.destroy()
          val installed = s.installedOnDeviceLanguages
          val wanted = (spoken + listOf("en-IN", "hi-IN", device)).distinctBy { it.lowercase() }
          allowed = wanted.mapNotNull { w -> installed.firstOrNull { it.equals(w, true) } }.take(3)
          // the two likeliest languages missing: the phone fetches them for next time (Google's speech model, no audio sent)
          for (w in wanted.take(2)) {
            if (installed.any { it.equals(w, true) } || s.pendingOnDeviceLanguages.any { it.equals(w, true) } ||
              s.supportedOnDeviceLanguages.none { it.equals(w, true) }) continue
            try {
              val dl = SpeechRecognizer.createOnDeviceSpeechRecognizer(c)
              dl.triggerModelDownload(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE, w))
              main.postDelayed({ dl.destroy() }, 5_000)
            } catch (_: Exception) {}
          }
          val hit = wanted.firstOrNull { w -> installed.any { it.equals(w, true) } }
            ?: installed.firstOrNull { it.substringBefore('-').equals(Locale.getDefault().language, true) }
            ?: installed.firstOrNull { it.startsWith("en", true) }
            ?: installed.firstOrNull()
          then(hit ?: device)
        }
        override fun onError(error: Int) {
          probe.destroy()
          then(device)
        }
      })
    } catch (e: Exception) {
      probe.destroy()
      then(device)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PingUpCaptions")
    Events("onCaption", "onCaptionError")

    /** onDevice: the phone has an on-device recognizer; tap: it can read the call's own mic (Android 13+) */
    Function("availability") {
      val c = context
      mapOf("onDevice" to onDevice(c), "tap" to canFeed(), "sdk" to Build.VERSION.SDK_INT)
    }

    AsyncFunction("start") { spoken: List<String>?, promise: Promise ->
      val c = context
      if (!onDevice(c)) return@AsyncFunction promise.resolve(mapOf("ok" to false, "reason" to "unavailable"))
      if (running) return@AsyncFunction promise.resolve(mapOf("ok" to true, "language" to language, "tap" to (feed != null)))
      pickLanguage(c!!, spoken.orEmpty().filter { it.isNotBlank() }.take(4)) { lang ->
        language = lang
        heard = null
        running = true
        failures = 0
        listenOnce()
        promise.resolve(mapOf("ok" to true, "language" to lang, "tap" to (feed != null)))
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") { stopAll() }.runOnQueue(Queues.MAIN)

    OnDestroy { main.post { stopAll() } }
  }
}
