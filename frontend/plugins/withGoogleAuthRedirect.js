/**
 * Google Sign-In redirect for the native (development / EAS) build.
 *
 * expo-auth-session's Google provider sends Google `redirect_uri = <android.package>:/oauthredirect`
 * (app.pingup.mobile:/oauthredirect) in development and store builds. Android only hands that URL
 * back to PingUp if MainActivity claims the `app.pingup.mobile` scheme; without it, Chrome has no app
 * to open and treats the URL as a search. This adds that scheme to the existing VIEW/BROWSABLE filter.
 *
 * It isn't put in app.json `scheme` because expo-linking warns on every createURL() when there is
 * more than one scheme there. Expo Go ignores this file (Google sign-in is off there).
 */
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
