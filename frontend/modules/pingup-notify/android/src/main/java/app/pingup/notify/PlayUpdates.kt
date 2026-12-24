package app.pingup.notify

import android.app.Activity
import android.content.Context
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability

/** Google Play in-app updates. Sideloaded / dev builds: Play answers "not available" or fails, and JS opens the store. */
class PlayUpdates(context: Context, private val emit: (Map<String, Any?>) -> Unit) {
  private val manager: AppUpdateManager = AppUpdateManagerFactory.create(context.applicationContext)
  private var listening = false
  private val listener = InstallStateUpdatedListener { s ->
    emit(mapOf("status" to status(s.installStatus()), "downloaded" to s.bytesDownloaded().toDouble(), "total" to s.totalBytesToDownload().toDouble()))
  }

  private fun status(code: Int) = when (code) {
    InstallStatus.PENDING -> "pending"
    InstallStatus.DOWNLOADING -> "downloading"
    InstallStatus.DOWNLOADED -> "downloaded"
    InstallStatus.INSTALLING -> "installing"
    InstallStatus.INSTALLED -> "installed"
    InstallStatus.FAILED -> "failed"
    InstallStatus.CANCELED -> "canceled"
    else -> "unknown"
  }

  /** { available, flexible, immediate, inProgress, status, versionCode } */
  fun check(done: (Map<String, Any?>?, Exception?) -> Unit) {
    manager.appUpdateInfo
      .addOnSuccessListener { info ->
        val availability = info.updateAvailability()
        done(mapOf(
          "available" to (availability == UpdateAvailability.UPDATE_AVAILABLE),
          "inProgress" to (availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS),
          "flexible" to info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE),
          "immediate" to info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE),
          "status" to status(info.installStatus()),
          "versionCode" to info.availableVersionCode().toDouble(),
        ), null)
      }
      .addOnFailureListener { done(null, it) }
  }

  /** Starts Play's own update screen. Resolves with true when the person accepted it. */
  fun start(activity: Activity, immediate: Boolean, done: (Boolean?, Exception?) -> Unit) {
    manager.appUpdateInfo
      .addOnSuccessListener { info ->
        val type = if (immediate) AppUpdateType.IMMEDIATE else AppUpdateType.FLEXIBLE
        val ok = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE ||
          (immediate && info.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS)
        if (!ok || !info.isUpdateTypeAllowed(type)) return@addOnSuccessListener done(false, null)
        if (!immediate && !listening) {
          manager.registerListener(listener)
          listening = true
        }
        manager.startUpdateFlow(info, activity, AppUpdateOptions.newBuilder(type).build())
          .addOnSuccessListener { code -> done(code == Activity.RESULT_OK, null) }
          .addOnFailureListener { done(null, it) }
      }
      .addOnFailureListener { done(null, it) }
  }

  /** "Restart to update" after a flexible download. */
  fun complete() { manager.completeUpdate() }

  fun stop() {
    if (listening) manager.unregisterListener(listener)
    listening = false
  }
}
