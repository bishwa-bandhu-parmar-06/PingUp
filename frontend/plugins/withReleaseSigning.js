/** Signs release builds made on this PC with the key in credentials.json; without that file, the test key is used. */
const { withAppBuildGradle } = require('expo/config-plugins');

const MARK = '// pingup-release-signing';
const BLOCK = `
        ${MARK}
        def credentialsFile = rootProject.file('../credentials.json')
        if (credentialsFile.exists()) {
            def key = new groovy.json.JsonSlurper().parse(credentialsFile).android.keystore
            release {
                storeFile rootProject.file("../\${key.keystorePath}")
                storePassword key.keystorePassword
                keyAlias key.keyAlias
                keyPassword key.keyPassword
            }
        }`;

function addReleaseSigning(gradle) {
  if (gradle.includes(MARK)) return gradle;
  const withKey = gradle.replace(/signingConfigs\s*\{/, (m) => m + BLOCK);
  const out = withKey.replace(
    /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/,
    '$1signingConfig signingConfigs.findByName("release") ?: signingConfigs.debug',
  );
  if (withKey === gradle || out === withKey) throw new Error('withReleaseSigning: build.gradle has changed, update this plugin.');
  return out;
}

module.exports = (config) => withAppBuildGradle(config, (c) => {
  c.modResults.contents = addReleaseSigning(c.modResults.contents);
  return c;
});
module.exports.addReleaseSigning = addReleaseSigning;
