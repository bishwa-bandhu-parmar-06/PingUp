/** Android per-app language: lists the app's languages (res/xml/locales_config.xml → android:localeConfig) so the
 *  system Settings language picker offers them, and keeps the screen alive when the language changes. */
const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');

const xml = (locales) => `<?xml version="1.0" encoding="utf-8"?>
<locale-config xmlns:android="http://schemas.android.com/apk/res/android">
${locales.map((l) => `  <locale android:name="${l}" />`).join('\n')}
</locale-config>
`;

module.exports = function withLocaleConfig(config, { locales = ['en'] } = {}) {
  config = withDangerousMod(config, ['android', (cfg) => {
    const dir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res/xml');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'locales_config.xml'), xml(locales));
    return cfg;
  }]);
  return withAndroidManifest(config, (cfg) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults).$['android:localeConfig'] = '@xml/locales_config';
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    // the JS strings switch in place; no activity restart (and lost screen history) on a language change
    const changes = new Set((activity.$['android:configChanges'] ?? '').split('|').filter(Boolean));
    changes.add('locale');
    changes.add('layoutDirection');
    activity.$['android:configChanges'] = [...changes].join('|');
    return cfg;
  });
};
