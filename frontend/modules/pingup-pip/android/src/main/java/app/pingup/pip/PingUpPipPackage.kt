package app.pingup.pip

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/** Installs the tap before React Native (and react-native-webrtc) starts. */
class PingUpPipPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context?): List<ApplicationLifecycleListener> =
    listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) {
        AudioTap.install(application)
        ScreenAudio.install()
      }
    })
}
