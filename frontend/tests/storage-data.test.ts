import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  addUsage, allowsAutoDownload, autoDownloadAllowed, autoDownloadLabel, classifyNetwork, DEFAULT_DATA_SETTINGS, emptyUsage, mediaKindOf, mergeUsage,
  parseDataSettings, parseUsage, setAutoDownloadGate, socketCategory, spaceByChat, usageTotal,
} from '../src/lib/dataSettingsCore';
import { audioBitrate, transportBytes, videoProfile } from '../src/lib/rtc/quality';

test('defaults: less data for calls on, all media on mobile data and Wi-Fi, none when roaming', () => {
  const d = parseDataSettings(null);
  assert.equal(d.lessDataCalls, true);
  assert.deepEqual(d.autoDownload.mobile, ['photo', 'audio', 'video', 'document']);
  assert.deepEqual(d.autoDownload.wifi, ['photo', 'audio', 'video', 'document']);
  assert.deepEqual(d.autoDownload.roaming, []);
  assert.equal(d.uploadQuality, 'standard');
  assert.equal(d.downloadQuality, 'auto');
});

test('saved settings survive a reload; junk falls back to defaults', () => {
  const s = parseDataSettings(JSON.stringify({ lessDataCalls: false, uploadQuality: 'hd', downloadQuality: 'original', autoDownload: { mobile: ['photo', 'evil'], wifi: [], roaming: ['audio'] } }));
  assert.equal(s.lessDataCalls, false);
  assert.equal(s.uploadQuality, 'hd');
  assert.equal(s.downloadQuality, 'original');
  assert.deepEqual(s.autoDownload, { mobile: ['photo'], wifi: [], roaming: ['audio'] });
  assert.deepEqual(parseDataSettings('{not json'), DEFAULT_DATA_SETTINGS);
  assert.equal(parseDataSettings(JSON.stringify({ uploadQuality: '8k' })).uploadQuality, 'standard');
});

test('auto-download follows the network and media type', () => {
  const s = parseDataSettings(JSON.stringify({ autoDownload: { mobile: ['photo', 'audio'], wifi: ['photo', 'audio', 'video', 'document'], roaming: [] } }));
  assert.equal(mediaKindOf('image/webp'), 'photo');
  assert.equal(mediaKindOf('audio/mp4'), 'audio');
  assert.equal(mediaKindOf('video/mp4'), 'video');
  assert.equal(mediaKindOf('application/pdf'), 'document');
  assert.equal(allowsAutoDownload(s, 'mobile', 'video/mp4'), false);
  assert.equal(allowsAutoDownload(s, 'wifi', 'video/mp4'), true);
  assert.equal(allowsAutoDownload(s, 'roaming', 'image/jpeg'), false);
  assert.equal(autoDownloadLabel([]), 'No media');
  assert.equal(autoDownloadLabel(['photo', 'audio', 'video', 'document']), 'All media');
  assert.equal(autoDownloadLabel(['document', 'photo']), 'Photos, Documents');
});

test('network kind: Wi-Fi wins; mobile data on a roaming network uses the roaming rule', () => {
  assert.equal(classifyNetwork('WIFI', false), 'wifi');
  assert.equal(classifyNetwork('ETHERNET', true), 'wifi');
  assert.equal(classifyNetwork('CELLULAR', false), 'mobile');
  assert.equal(classifyNetwork('CELLULAR', true), 'roaming');
  // no expo-network in the build: the phone's own roaming flag still counts
  assert.equal(classifyNetwork(undefined, true), 'roaming');
  assert.equal(classifyNetwork(undefined, false), 'mobile');
  const s = parseDataSettings(JSON.stringify({ autoDownload: { mobile: ['photo', 'video'], wifi: ['photo', 'video'], roaming: ['photo'] } }));
  assert.equal(allowsAutoDownload(s, classifyNetwork('CELLULAR', true), 'video/mp4'), false);
  assert.equal(allowsAutoDownload(s, classifyNetwork('CELLULAR', true), 'image/jpeg'), true);
  assert.equal(allowsAutoDownload(s, classifyNetwork('CELLULAR', false), 'video/mp4'), true);
});

test('the message stores ask the gate (default allows everything)', () => {
  assert.equal(autoDownloadAllowed('video/mp4'), true);
  setAutoDownloadGate((m) => !m?.startsWith('video/'));
  assert.equal(autoDownloadAllowed('video/mp4'), false);
  assert.equal(autoDownloadAllowed('image/png'), true);
  setAutoDownloadGate(() => true);
  for (const f of ['src/store/live.ts', 'src/store/secure.ts', 'src/components/MediaBits.tsx']) {
    assert.match(readFileSync(f, 'utf8'), /autoDownloadAllowed\(/, f);
  }
});

test('network usage adds up by category and network, survives reload, resets', () => {
  let u = emptyUsage(1000);
  u = addUsage(u, 'media', 'wifi', 5000, 0);
  u = addUsage(u, 'messages', 'mobile', 120, 300);
  u = addUsage(u, 'calls', 'mobile', 0, 0); // nothing moved: not counted
  assert.deepEqual(usageTotal(u), { sent: 5120, received: 300 });
  assert.equal(u.byCategory.calls.count, 0);
  assert.equal(u.byNetwork.wifi.sent, 5000);
  const back = parseUsage(JSON.stringify(u), 9999);
  assert.deepEqual(back, u);
  assert.equal(parseUsage('garbage', 42).since, 42);
  const merged = mergeUsage(back, addUsage(emptyUsage(5000), 'status', 'mobile', 10, 0));
  assert.equal(merged.since, 1000);
  assert.equal(merged.byCategory.status.sent, 10);
  assert.equal(addUsage(u, 'media', 'wifi', -5, Number.NaN), u);
});

test('socket events are sorted into calls, status and messages', () => {
  assert.equal(socketCategory('call:signal'), 'calls');
  assert.equal(socketCategory('status:new'), 'status');
  assert.equal(socketCategory('message:new'), 'messages');
});

test('use less data for calls caps quality but keeps video on', () => {
  const full = videoProfile('good');
  const saver = videoProfile('good', { saver: true });
  assert.equal(saver.enabled, true);
  assert.ok(saver.maxBitrate < full.maxBitrate);
  assert.ok(audioBitrate('good', false, true) < audioBitrate('good'));
  assert.equal(videoProfile('good', { lowData: true }).enabled, false);
  assert.deepEqual(transportBytes([{ type: 'transport', bytesSent: 10, bytesReceived: 20 }]), { sent: 10, received: 20 });
  assert.deepEqual(transportBytes([{ type: 'candidate-pair', nominated: true, bytesSent: 3, bytesReceived: 4 }]), { sent: 3, received: 4 });
});

test('free up storage lists chats biggest first', () => {
  const rows = [
    { chat_id: 'a', size: 100 }, { chat_id: 'b', size: 900 }, { chat_id: 'a', size: 50 }, { chat_id: null, size: 5000 },
  ];
  assert.deepEqual(spaceByChat(rows), [{ chatId: 'b', bytes: 900, count: 1 }, { chatId: 'a', bytes: 150, count: 2 }]);
});

test('locked chats stay hidden in the storage screens until unlocked', () => {
  const list = readFileSync('src/app/free-up-storage.tsx', 'utf8');
  assert.match(list, /chatLock\.known\(callControls\.myId, state\.live\) \? allChats\.filter\(\(c\) => !locked\.has\(c\.chatId\)\) : \[\]/);
  const one = readFileSync('src/app/chat-storage.tsx', 'utf8');
  assert.ok(one.indexOf('if (!lockKnown || mustUnlock) return') < one.indexOf('if (!chat) return'));
  assert.match(one, /nav\.replace\(\{ pathname: '\/chat-unlock'/);
});

test('clear all app data asks first', () => {
  const src = readFileSync('src/app/free-up-storage.tsx', 'utf8');
  assert.match(src, /title=\{t\('storage\.clearAllTitle'\)\}/);
  assert.match(src, /onConfirm=\{\(\) => \{ setConfirm\(null\); void logOutThisPhone\(true/);
});
