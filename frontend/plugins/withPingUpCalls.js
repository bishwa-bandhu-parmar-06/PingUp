/**
 * PingUp call features for the native (development / EAS) build.
 *
 *  - live audio/video (react-native-webrtc): camera, microphone, audio routing, network state
 *  - screen share (Android MediaProjection): react-native-webrtc ships `MediaProjectionService`; Android 14+
 *    needs FOREGROUND_SERVICE_MEDIA_PROJECTION and the user approves every share in a system dialog.
 *
 * Options: { screenShare?: boolean = true } — the build-time feature flag. With `false` the
 * MediaProjection service is removed from the merged manifest and the app hides nothing but tells
 * the user screen share isn't in this build. Expo Go ignores this file (it can't load native code).
 */
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const CALL_PERMISSIONS = [
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.BLUETOOTH_CONNECT',
];
const SCREEN_SHARE_PERMISSIONS = [
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
  'android.permission.POST_NOTIFICATIONS',
];
const SERVICE = 'com.oney.WebRTCModule.MediaProjectionService';

function withPingUpCalls(config, props = {}) {
  const screenShare = props.screenShare !== false;
  config = AndroidConfig.Permissions.withPermissions(config, [...CALL_PERMISSIONS, ...(screenShare ? SCREEN_SHARE_PERMISSIONS : [])]);
  return withAndroidManifest(config, (c) => {
    const manifest = c.modResults.manifest;
    manifest.$ = { ...manifest.$, 'xmlns:tools': 'http://schemas.android.com/tools' };
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    app.service = (app.service ?? []).filter((s) => s.$['android:name'] !== SERVICE);
    app.service.push({
      $: screenShare
        ? { 'android:name': SERVICE, 'android:exported': 'false', 'android:foregroundServiceType': 'mediaProjection', 'tools:replace': 'android:foregroundServiceType' }
        : { 'android:name': SERVICE, 'tools:node': 'remove' },
    });
    return c;
  });
}

module.exports = withPingUpCalls;
