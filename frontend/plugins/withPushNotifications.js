/** Push notifications (Firebase Cloud Messaging) for the native build. */
const fs = require('fs');
const path = require('path');

const FILE = './google-services.json';

function withPushNotifications(config) {
  const cloudFile = process.env.GOOGLE_SERVICES_JSON;
  if (cloudFile && fs.existsSync(cloudFile)) {
    config.android = { ...config.android, googleServicesFile: cloudFile };
    return config;
  }
  const abs = path.join(config._internal?.projectRoot ?? process.cwd(), FILE);
  if (fs.existsSync(abs)) {
    config.android = { ...config.android, googleServicesFile: FILE };
  }
  return config;
}

module.exports = withPushNotifications;
