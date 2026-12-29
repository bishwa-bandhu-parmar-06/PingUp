package app.pingup.pip

import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.Translator
import com.google.mlkit.nl.translate.TranslatorOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Live captions in the viewer's language: ML Kit translates on this phone (only the language model is downloaded,
 *  once; caption text never leaves the phone). */
class PingUpTranslateModule : Module() {
  private val translators = HashMap<String, Translator>()
  private val ready = HashSet<String>()

  private fun translator(from: String, to: String): Pair<String, Translator>? {
    val src = TranslateLanguage.fromLanguageTag(from) ?: return null
    val dst = TranslateLanguage.fromLanguageTag(to) ?: return null
    if (src == dst) return null
    val key = "$src>$dst"
    return key to translators.getOrPut(key) {
      Translation.getClient(TranslatorOptions.Builder().setSourceLanguage(src).setTargetLanguage(dst).build())
    }
  }

  private fun closeAll() {
    for (t in translators.values) try { t.close() } catch (_: Exception) {}
    translators.clear()
    ready.clear()
  }

  override fun definition() = ModuleDefinition {
    Name("PingUpTranslate")

    /** null: this pair can't be translated here (unsupported language, or the model couldn't download) */
    AsyncFunction("translate") { text: String, from: String, to: String, promise: Promise ->
      val (key, t) = translator(from, to) ?: return@AsyncFunction promise.resolve(null)
      val run = {
        t.translate(text)
          .addOnSuccessListener { promise.resolve(it) }
          .addOnFailureListener { promise.resolve(null) }
      }
      if (key in ready) run()
      else t.downloadModelIfNeeded(DownloadConditions.Builder().build())
        .addOnSuccessListener { ready.add(key); run() }
        .addOnFailureListener { promise.resolve(null) }
    }

    /** captions are off: free the translators (models stay downloaded) */
    Function("release") { closeAll() }

    OnDestroy { closeAll() }
  }
}
