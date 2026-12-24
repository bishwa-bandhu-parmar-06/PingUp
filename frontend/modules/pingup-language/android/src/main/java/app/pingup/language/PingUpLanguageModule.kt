package app.pingup.language

import android.app.LocaleManager
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Resources
import android.net.Uri
import android.os.Build
import android.os.LocaleList
import android.provider.Settings
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.nl.languageid.LanguageIdentification
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.TranslateRemoteModel
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.TranslatorOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** App language (Android per-app locales), on-device voice-note transcription and on-device translation (ML Kit). */
class PingUpLanguageModule : Module() {
  private val context get() = appContext.reactContext ?: throw IllegalStateException("no context")
  private var transcriber: Any? = null

  private fun speech(): Transcriber? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null
    return (transcriber as? Transcriber) ?: Transcriber(context).also { transcriber = it }
  }

  private fun model(lang: String) = TranslateRemoteModel.Builder(lang).build()

  override fun definition() = ModuleDefinition {
    Name("PingUpLanguage")

    Constants("sdk" to Build.VERSION.SDK_INT)

    /* ---------- app language ---------- */
    Function("getAppLanguage") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return@Function ""
      context.getSystemService(LocaleManager::class.java)?.applicationLocales?.toLanguageTags() ?: ""
    }
    AsyncFunction("setAppLanguage") { tag: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return@AsyncFunction false
      val lm = context.getSystemService(LocaleManager::class.java) ?: return@AsyncFunction false
      val next = if (tag.isBlank()) LocaleList.getEmptyLocaleList() else LocaleList.forLanguageTags(tag)
      if (lm.applicationLocales.toLanguageTags() != next.toLanguageTags()) lm.applicationLocales = next
      true
    }.runOnQueue(Queues.MAIN)
    Function("getSystemLanguages") {
      val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.getSystemService(LocaleManager::class.java)?.systemLocales ?: Resources.getSystem().configuration.locales
      } else Resources.getSystem().configuration.locales
      (0 until list.size()).map { list[it].toLanguageTag() }
    }

    /** Phones stay portrait; tablets and unfolded foldables (smallest width ≥ 600 dp) rotate freely. */
    AsyncFunction("applyOrientation") {
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      val large = activity.resources.configuration.smallestScreenWidthDp >= 600
      val want = if (large) ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
      if (activity.requestedOrientation != want) activity.requestedOrientation = want
      large
    }.runOnQueue(Queues.MAIN)

    /* ---------- voice-note transcription (on device) ---------- */
    AsyncFunction("speechStatus") { lang: String, promise: Promise ->
      val s = speech() ?: return@AsyncFunction promise.resolve(mapOf("onDevice" to false, "tooOld" to true))
      s.support(lang, promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("downloadSpeechLanguage") { lang: String, promise: Promise ->
      val s = speech() ?: return@AsyncFunction promise.resolve("unavailable")
      s.download(lang, promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("transcribe") { uri: String, lang: String, durationMs: Double, promise: Promise ->
      val s = speech() ?: return@AsyncFunction promise.reject("ERR_UNSUPPORTED_ANDROID", "Needs Android 13 or newer", null)
      val path = Uri.parse(uri).path ?: uri
      s.start(path, lang, durationMs.toLong(), promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelTranscribe") { (transcriber as? Transcriber)?.cancel() }.runOnQueue(Queues.MAIN)
    Function("openSpeechSettings") {
      // the phone's voice input settings, where offline speech packs are managed
      val i = Intent(Settings.ACTION_VOICE_INPUT_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try { context.startActivity(i); true } catch (_: Exception) {
        try { context.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true } catch (_: Exception) { false }
      }
    }

    /* ---------- translation (ML Kit, on device after the model download) ---------- */
    Function("translationLanguages") { TranslateLanguage.getAllLanguages() }
    AsyncFunction("identifyLanguage") { text: String, promise: Promise ->
      val client = LanguageIdentification.getClient()
      client.identifyLanguage(text)
        .addOnSuccessListener { promise.resolve(it) }
        .addOnFailureListener { promise.reject("ERR_LANGUAGE_ID", it.message, it) }
        .addOnCompleteListener { client.close() }
    }
    AsyncFunction("downloadedTranslationModels") { promise: Promise ->
      RemoteModelManager.getInstance().getDownloadedModels(TranslateRemoteModel::class.java)
        .addOnSuccessListener { set -> promise.resolve(set.map { it.language }) }
        .addOnFailureListener { promise.reject("ERR_MODELS", it.message, it) }
    }
    AsyncFunction("downloadTranslationModel") { lang: String, wifiOnly: Boolean, promise: Promise ->
      val conditions = DownloadConditions.Builder().apply { if (wifiOnly) requireWifi() }.build()
      RemoteModelManager.getInstance().download(model(lang), conditions)
        .addOnSuccessListener { promise.resolve(true) }
        .addOnFailureListener { promise.reject("ERR_DOWNLOAD", it.message, it) }
    }
    AsyncFunction("deleteTranslationModel") { lang: String, promise: Promise ->
      RemoteModelManager.getInstance().deleteDownloadedModel(model(lang))
        .addOnSuccessListener { promise.resolve(true) }
        .addOnFailureListener { promise.reject("ERR_DELETE", it.message, it) }
    }
    AsyncFunction("translate") { text: String, from: String, to: String, promise: Promise ->
      val manager = RemoteModelManager.getInstance()
      manager.getDownloadedModels(TranslateRemoteModel::class.java).addOnSuccessListener { set ->
        val have = set.map { it.language }.toSet()
        // never downloads here: the app asks first
        val missing = listOf(from, to).filter { it != TranslateLanguage.ENGLISH && it !in have }
        if (missing.isNotEmpty()) return@addOnSuccessListener promise.reject("ERR_MODEL_MISSING", missing.joinToString(","), null)
        val translator = Translation.getClient(TranslatorOptions.Builder().setSourceLanguage(from).setTargetLanguage(to).build())
        translator.translate(text)
          .addOnSuccessListener { promise.resolve(it) }
          .addOnFailureListener { promise.reject("ERR_TRANSLATE", it.message, it) }
          .addOnCompleteListener { translator.close() }
      }.addOnFailureListener { promise.reject("ERR_MODELS", it.message, it) }
    }
  }
}
