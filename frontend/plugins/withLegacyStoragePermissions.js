/** Caps the legacy storage permissions at the Android versions that still use them. */
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const CAPS = {
  'android.permission.WRITE_EXTERNAL_STORAGE': '28',
  'android.permission.READ_EXTERNAL_STORAGE': '28',
};

module.exports = function withLegacyStoragePermissions(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = AndroidConfig.Manifest.ensureToolsAvailable(cfg.modResults).manifest;
    const list = (manifest['uses-permission'] = manifest['uses-permission'] ?? []);
    for (const [name, maxSdk] of Object.entries(CAPS)) {
      let entry = list.find((p) => p.$['android:name'] === name);
      if (!entry) {
        entry = { $: { 'android:name': name } };
        list.push(entry);
      }
      entry.$['android:maxSdkVersion'] = maxSdk;
      entry.$['tools:replace'] = 'android:maxSdkVersion';
    }
    return cfg;
  });
};
