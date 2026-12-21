package app.pingup.appicon

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Settings › Appearance › App icon. Every icon is an <activity-alias> ".MainActivity_<id>" (added by
 * plugins/withAppIcons.js); exactly one is enabled. The new alias is enabled before the others are
 * disabled, with DONT_KILL_APP, so the app keeps running and the launcher always has an entry.
 */
class PingUpAppIconModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("NO_CONTEXT", "No Android context", null)

  private fun component(id: String) = ComponentName(context.packageName, "${context.packageName}.MainActivity_$id")

  override fun definition() = ModuleDefinition {
    Name("PingUpAppIcon")

    /** the enabled icon of `ids` ("classic" is on unless something else was switched on) */
    Function("getIcon") { ids: List<String> ->
      val pm = context.packageManager
      ids.firstOrNull { id ->
        when (pm.getComponentEnabledSetting(component(id))) {
          PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
          PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> id == "classic"
          else -> false
        }
      } ?: "classic"
    }

    Function("setIcon") { id: String, ids: List<String> ->
      if (id !in ids) throw CodedException("UNKNOWN_ICON", "Unknown icon $id", null)
      val pm = context.packageManager
      pm.setComponentEnabledSetting(component(id), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
      for (other in ids) {
        if (other == id) continue
        pm.setComponentEnabledSetting(component(other), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
      }
      true
    }
  }
}
