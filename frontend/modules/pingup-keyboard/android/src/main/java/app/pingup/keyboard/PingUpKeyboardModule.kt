package app.pingup.keyboard

import android.content.Context
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Incognito keyboard: asks the keyboard not to learn from a text field (IME_FLAG_NO_PERSONALIZED_LEARNING).
 *  React Native resets imeOptions when some props change, so JS sets it again on every focus. */
class PingUpKeyboardModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PingUpKeyboard")

    AsyncFunction("setIncognito") { viewTag: Int, on: Boolean ->
      val view = appContext.findView<EditText>(viewTag) ?: return@AsyncFunction false
      val flag = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
      val next = if (on) view.imeOptions or flag else view.imeOptions and flag.inv()
      if (next != view.imeOptions) {
        view.imeOptions = next
        // the open keyboard picks the new flag up now, not only on the next focus
        (view.context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.restartInput(view)
      }
      true
    }.runOnQueue(Queues.MAIN)
  }
}
