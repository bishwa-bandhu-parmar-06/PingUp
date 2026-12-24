/** Share → PingUp: ACTION_SEND / ACTION_SEND_MULTIPLE on the main activity (read by modules/pingup-share). */
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

// what a chat can send: text, photos, videos, audio, and the document types the composer accepts
const SEND_TYPES = [
  'text/plain', 'image/*', 'video/*', 'audio/*', 'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
];
// several files at once: everything above except plain text
const MULTIPLE_TYPES = SEND_TYPES.filter((t) => t !== 'text/plain');

const filter = (action, types) => ({
  $: { 'android:label': '@string/app_name' },
  action: [{ $: { 'android:name': action } }],
  category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
  data: types.map((t) => ({ $: { 'android:mimeType': t } })),
});

const isOurs = (f) => (f.action || []).some((a) => ['android.intent.action.SEND', 'android.intent.action.SEND_MULTIPLE'].includes(a.$['android:name']));

function withShareIntents(config) {
  return withAndroidManifest(config, (c) => {
    const main = AndroidConfig.Manifest.getMainActivityOrThrow(c.modResults);
    // replaced on every prebuild, never duplicated
    const kept = (main['intent-filter'] || []).filter((f) => !isOurs(f));
    const ours = [filter('android.intent.action.SEND', SEND_TYPES), filter('android.intent.action.SEND_MULTIPLE', MULTIPLE_TYPES)];
    main['intent-filter'] = [...kept, ...ours];
    return c;
  });
}

module.exports = withShareIntents;
module.exports.SEND_TYPES = SEND_TYPES;
