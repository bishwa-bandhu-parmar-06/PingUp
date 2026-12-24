/** Picture-in-picture for video calls: the main activity may shrink into the PiP window (modules/pingup-pip). */
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

function allowPip(manifest) {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  activity.$['android:supportsPictureInPicture'] = 'true';
  activity.$['android:resizeableActivity'] = 'true';
  return manifest;
}

const withPingUpPip = (config) => withAndroidManifest(config, (c) => {
  c.modResults = allowPip(c.modResults);
  return c;
});

module.exports = withPingUpPip;
module.exports.allowPip = allowPip;
