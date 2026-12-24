package app.pingup.widget

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS pushes a small JSON snapshot (see src/lib/widgetCore.ts); the widget keeps the last one. */
class PingUpWidgetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PingUpWidget")

    AsyncFunction("update") { json: String ->
      if (json.length > 16_384) return@AsyncFunction false
      appContext.reactContext?.applicationContext?.let { WidgetStore.save(it, json) }
      true
    }
    /** logout / clear local data: back to "Open PingUp" */
    AsyncFunction("clear") {
      appContext.reactContext?.applicationContext?.let { WidgetStore.save(it, null) }
    }
  }
}
