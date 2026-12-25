/** PingUp call features for the native (development / EAS) build. */
const { AndroidConfig, withAndroidManifest, withMainApplication } = require('expo/config-plugins');

const CALL_PERMISSIONS = [
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.BLUETOOTH_CONNECT',
  // ongoing-call foreground service (keeps the mic / camera while PingUp is in the background)
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MICROPHONE',
  'android.permission.FOREGROUND_SERVICE_CAMERA',
  // phoneCall type with Telecom (needs MANAGE_OWN_CALLS, a normal permission)
  'android.permission.FOREGROUND_SERVICE_PHONE_CALL',
  'android.permission.MANAGE_OWN_CALLS',
  'android.permission.POST_NOTIFICATIONS',
];
const SCREEN_SHARE_PERMISSIONS = [
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
  'android.permission.POST_NOTIFICATIONS',
];
const SERVICE = 'com.oney.WebRTCModule.MediaProjectionService';
const CALL_SERVICE = 'app.pingup.notify.PingUpCallService';

const MEDIA_PROJECTION_ON = 'com.oney.WebRTCModule.WebRTCModuleOptions.getInstance().enableMediaProjectionService = true';

/** react-native-webrtc starts its screen-share service only when this is set; Android 10+ shares nothing without it. */
function enableScreenShareService(source) {
  if (source.includes(MEDIA_PROJECTION_ON)) return source;
  const out = source.replace(/^([ \t]*)super\.onCreate\(\)[ \t]*$/m, (line, indent) => `${line}\n${indent}${MEDIA_PROJECTION_ON}`);
  if (out === source) throw new Error('withPingUpCalls: super.onCreate() not found in MainApplication');
  return out;
}

function withPingUpCalls(config, props = {}) {
  const screenShare = props.screenShare !== false;
  config = AndroidConfig.Permissions.withPermissions(config, [...CALL_PERMISSIONS, ...(screenShare ? SCREEN_SHARE_PERMISSIONS : [])]);
  if (screenShare) {
    config = withMainApplication(config, (c) => {
      c.modResults.contents = enableScreenShareService(c.modResults.contents);
      return c;
    });
  }
  return withAndroidManifest(config, (c) => {
    const manifest = c.modResults.manifest;
    manifest.$ = { ...manifest.$, 'xmlns:tools': 'http://schemas.android.com/tools' };
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    app.service = (app.service ?? []).filter((s) => s.$['android:name'] !== SERVICE && s.$['android:name'] !== CALL_SERVICE);
    app.service.push({ $: { 'android:name': CALL_SERVICE, 'android:exported': 'false', 'android:foregroundServiceType': 'phoneCall|microphone|camera' } });
    app.service.push({
      $: screenShare
        ? { 'android:name': SERVICE, 'android:exported': 'false', 'android:foregroundServiceType': 'mediaProjection', 'tools:replace': 'android:foregroundServiceType' }
        : { 'android:name': SERVICE, 'tools:node': 'remove' },
    });
    return c;
  });
}

module.exports = withPingUpCalls;
module.exports.enableScreenShareService = enableScreenShareService;
