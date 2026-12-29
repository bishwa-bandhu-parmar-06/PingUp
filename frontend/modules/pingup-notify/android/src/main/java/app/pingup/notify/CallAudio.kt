package app.pingup.notify

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.core.content.ContextCompat

/** Where a call's sound goes: loudspeaker, earpiece or a headset, also one connected during the call.
 *  Everything runs on the main thread. */
@Suppress("DEPRECATION")
internal object CallAudio {
  /** Android 7-11 open the Bluetooth call channel in about a second; after this the phone's own sound is used */
  private const val BLUETOOTH_WAIT_MS = 5_000L
  /** Android keeps a call volume per output, often near zero for the loudspeaker: lifted to this share */
  private const val SPEAKER_FLOOR = 0.6f
  private val WIRED = setOf(AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET)
  private val HEADSETS = WIRED + setOf(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET)

  private enum class Bluetooth { OFF, OPENING, ON, FAILED }

  private val main = Handler(Looper.getMainLooper())
  private var am: AudioManager? = null
  private var route = "off"
  private var bluetooth = Bluetooth.OFF
  /** held because of another app's call: the phone's call audio is left to that call meanwhile */
  private var suspended = false
  /** screen off while the phone is at the ear (earpiece only), so a cheek can't tap mute or hang up */
  private var proximity: PowerManager.WakeLock? = null
  private var app: Context? = null

  /** a Vaanio call has the phone's call audio (the route isn't "off") */
  val inCall: Boolean get() = route != "off"

  private val devices: AudioDeviceCallback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) { changed(added) }
    override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) { changed(removed) }
  }

  private val giveUp: Runnable = Runnable { if (bluetooth == Bluetooth.OPENING) bluetoothFailed() }

  private val bluetoothState: BroadcastReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      when (intent.getIntExtra(AudioManager.EXTRA_SCO_AUDIO_STATE, AudioManager.SCO_AUDIO_STATE_ERROR)) {
        AudioManager.SCO_AUDIO_STATE_CONNECTED -> if (bluetooth == Bluetooth.OPENING) {
          main.removeCallbacks(giveUp)
          bluetooth = Bluetooth.ON
          am?.isBluetoothScoOn = true
        }
        // closed by the headset: use the phone's own sound instead of silence
        AudioManager.SCO_AUDIO_STATE_DISCONNECTED -> if (bluetooth == Bluetooth.ON) bluetoothFailed()
      }
    }
  }

  /** "speaker", "auto" (speaker unless a headset is connected), "earpiece" (a headset wins) or
   *  "off" once no call is left. */
  fun set(context: Context, next: String) {
    val ctx = context.applicationContext
    main.post {
      val a = am ?: ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return@post
      am = a
      app = ctx
      val was = route
      route = next
      if (next == "off") {
        suspended = false
        CallFocus.stop()
        if (was != "off") {
          a.unregisterAudioDeviceCallback(devices)
          if (Build.VERSION.SDK_INT < 31) ctx.unregisterReceiver(bluetoothState)
        }
        if (Build.VERSION.SDK_INT >= 31) a.clearCommunicationDevice() else closeBluetooth(a)
        a.isSpeakerphoneOn = false
        a.mode = AudioManager.MODE_NORMAL
        nearEar(false)
        return@post
      }
      if (was == "off") CallFocus.start(ctx)
      // on hold for another app's call: the new route is used once the call is back
      if (suspended) return@post
      a.mode = AudioManager.MODE_IN_COMMUNICATION
      if (was == "off") {
        a.registerAudioDeviceCallback(devices, main)
        if (Build.VERSION.SDK_INT < 31) {
          val filter = IntentFilter(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED)
          ContextCompat.registerReceiver(ctx, bluetoothState, filter, ContextCompat.RECEIVER_EXPORTED)
        }
      }
      applyRoute(a)
      // just moved to the loudspeaker: make sure it's loud enough (volume keys still win after this)
      if (next != was && loud(next) && !loud(was)) liftSpeaker(a, 3)
    }
  }

  private fun loud(r: String) = r == "speaker" || r == "auto"

  /** Raises the loudspeaker's call volume to the floor, never lowers it. Telecom routes a moment
   *  later, so this waits until the call sound is really on the speaker (a few tries). */
  private fun liftSpeaker(a: AudioManager, tries: Int) {
    main.postDelayed({
      if (suspended || !loud(route) || headsetConnected(a)) return@postDelayed
      val onSpeaker = try {
        if (Build.VERSION.SDK_INT >= 31) a.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER else a.isSpeakerphoneOn
      } catch (_: Exception) { false }
      if (!onSpeaker) { if (tries > 1) liftSpeaker(a, tries - 1); return@postDelayed }
      try {
        val max = a.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)
        val floor = Math.ceil((max * SPEAKER_FLOOR).toDouble()).toInt()
        if (a.getStreamVolume(AudioManager.STREAM_VOICE_CALL) < floor) a.setStreamVolume(AudioManager.STREAM_VOICE_CALL, floor, 0)
      } catch (_: Exception) {
        // not allowed now (Do Not Disturb on some phones): the volume keys still work
      }
    }, 500L)
  }

  /** Held for another app's call: release the call mode and routes, so that call has the audio. */
  fun suspend() {
    main.post {
      val a = am ?: return@post
      if (route == "off" || suspended) return@post
      suspended = true
      release(a)
      a.mode = AudioManager.MODE_NORMAL
      nearEar(false)
    }
  }

  /** The other call ended: Vaanio's call takes the audio back. */
  fun resume() {
    main.post {
      if (!suspended) return@post
      suspended = false
      reapplyNow()
    }
  }

  /** The audio focus came back (e.g. a declined phone call reset the mode): mode and route again. */
  fun reapply() = main.post { if (!suspended) reapplyNow() }

  /** The call entered or left Telecom: Telecom's endpoints or AudioManager route it from now on. */
  fun telecomChanged() = main.post {
    val a = am ?: return@post
    if (route == "off" || suspended) return@post
    if (CallTelecom.managed()) release(a)
    applyRoute(a)
  }

  private fun reapplyNow() {
    val a = am ?: return
    if (route == "off") return
    a.mode = AudioManager.MODE_IN_COMMUNICATION
    applyRoute(a)
  }

  /** Drops this app's own device choice (Telecom, or another call, routes instead). */
  private fun release(a: AudioManager) {
    try {
      if (Build.VERSION.SDK_INT >= 31) a.clearCommunicationDevice() else closeBluetooth(a)
      a.isSpeakerphoneOn = false
    } catch (_: Exception) {}
  }

  private fun changed(list: Array<out AudioDeviceInfo>?) {
    val a = am ?: return
    if (suspended || route == "off" || list == null || list.none { it.type in HEADSETS }) return
    if (bluetooth == Bluetooth.FAILED) bluetooth = Bluetooth.OFF // a headset was reconnected: try again
    applyRoute(a)
  }

  private fun applyRoute(a: AudioManager) {
    pickDevice(a)
    nearEar(route == "earpiece" && !suspended && !headsetConnected(a))
  }

  private fun headsetConnected(a: AudioManager): Boolean = try {
    a.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in HEADSETS }
  } catch (_: Exception) {
    false
  }

  /** Proximity sensor on while the sound comes from the earpiece (needs only WAKE_LOCK, already declared). */
  private fun nearEar(on: Boolean) {
    try {
      val held = proximity?.isHeld == true
      if (on == held) return
      if (!on) {
        proximity?.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
        return
      }
      val pm = app?.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      if (!pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
      val lock = proximity ?: pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "PingUp:ear").apply { setReferenceCounted(false) }
      proximity = lock
      lock.acquire()
    } catch (_: Exception) {
      // no sensor or no permission: the screen just stays on
    }
  }

  private fun pickDevice(a: AudioManager) {
    try {
      // in Telecom: its call endpoints route the sound (speaker, earpiece, Bluetooth, wired)
      if (CallTelecom.route(route)) return
      if (Build.VERSION.SDK_INT >= 31) {
        val list = a.availableCommunicationDevices
        val builtIn = if (route == "earpiece") AudioDeviceInfo.TYPE_BUILTIN_EARPIECE else AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
        val headset = if (route == "speaker") null else list.firstOrNull { it.type in HEADSETS }
        val pick = headset ?: list.firstOrNull { it.type == builtIn }
        if (pick != null) a.setCommunicationDevice(pick) else a.clearCommunicationDevice()
        return
      }
      val outputs = a.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      val wired = outputs.any { it.type in WIRED }
      val headset = a.isBluetoothScoAvailableOffCall && outputs.any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
      if (route != "speaker" && !wired && headset) openBluetooth(a) else closeBluetooth(a)
      val onHeadset = wired || bluetooth == Bluetooth.OPENING || bluetooth == Bluetooth.ON
      a.isSpeakerphoneOn = route == "speaker" || (route == "auto" && !onHeadset)
    } catch (_: Exception) {
      // the device went away while it was being picked: its removal is reported next
    }
  }

  /* Android 7-11: a Bluetooth headset carries a call only over a channel the app opens itself */

  private fun openBluetooth(a: AudioManager) {
    if (bluetooth != Bluetooth.OFF) return
    bluetooth = Bluetooth.OPENING
    main.postDelayed(giveUp, BLUETOOTH_WAIT_MS)
    a.startBluetoothSco()
  }

  private fun closeBluetooth(a: AudioManager) {
    main.removeCallbacks(giveUp)
    if (bluetooth == Bluetooth.OPENING || bluetooth == Bluetooth.ON) {
      a.isBluetoothScoOn = false
      a.stopBluetoothSco()
    }
    bluetooth = Bluetooth.OFF
  }

  private fun bluetoothFailed() {
    val a = am ?: return
    closeBluetooth(a)
    bluetooth = Bluetooth.FAILED
    applyRoute(a)
  }
}
