/**
 * Push notifications (Firebase Cloud Messaging) for the native build.
 *
 * Put the Firebase config for package app.pingup.mobile at ./google-services.json (Firebase console ›
 * Project settings › Your apps › Android). While the file isn't there the build still works — PingUp
 * then just can't receive pushes (notifications from the open app, channels and settings all still work).
 *
 * The notification look, sounds and channels are handled by modules/pingup-notify.
 */
const fs = require('fs');
const path = require('path');

const FILE = './google-services.json';

function withPushNotifications(config) {
  const abs = path.join(config._internal?.projectRoot ?? process.cwd(), FILE);
  if (fs.existsSync(abs)) {
    config.android = { ...config.android, googleServicesFile: FILE };
  }
  return config;
}

module.exports = withPushNotifications;
