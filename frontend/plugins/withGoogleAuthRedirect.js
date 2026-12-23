/** Google Sign-In redirect for the native (development / EAS) build. */
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

function withGoogleAuthRedirect(config) {
  return withAndroidManifest(config, (c) => {
    const scheme = c.android?.package;
    if (!scheme) throw new Error('withGoogleAuthRedirect: set expo.android.package in app.json');
    if (!AndroidConfig.Scheme.hasScheme(scheme, c.modResults)) {
      c.modResults = AndroidConfig.Scheme.appendScheme(scheme, c.modResults);
    }
    return c;
  });
}

module.exports = withGoogleAuthRedirect;
