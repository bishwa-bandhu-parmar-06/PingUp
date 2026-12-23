/// <reference types="node" />
/** Settings › Notifications: defaults, stored settings, Android channels and previews. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  BUNDLED_RINGTONES, BUNDLED_TONES, DEFAULT_NOTIFY_SETTINGS, LIGHT_OPTIONS, PUSH_KINDS, VIBRATE_OPTIONS, channelFor, channelSpecs, clearsOnOpen, hash,
  lightHex, messagePreview, nativeConfig, parseNotifySettings, rawToneUri, reminderText, resetNotify, vibrationPattern, type NotifySettings,
} from '@/lib/notifySettingsCore';

const ROOT = path.join(__dirname, '..');
const withS = (patch: (s: NotifySettings) => void) => {
  const s = parseNotifySettings(JSON.stringify(DEFAULT_NOTIFY_SETTINGS));
  patch(s);
  return s;
};
const ids = (s: NotifySettings) => Object.fromEntries(channelSpecs(s).map((c) => [c.base, c.id]));

describe('defaults (as WhatsApp)', () => {
  it('tones on, reminders off, high priority + reactions on, default sounds, badge clears on open', () => {
    const d = DEFAULT_NOTIFY_SETTINGS;
    assert.equal(d.conversationTones, true);
    assert.equal(d.reminders, false);
    for (const k of ['messages', 'groups'] as const) {
      assert.equal(d[k].highPriority, true);
      assert.equal(d[k].reactions, true);
      assert.equal(d[k].vibrate, 'default');
      assert.equal(d[k].light, 'white');
      assert.equal(d[k].tone.uri, 'default');
    }
    assert.equal(d.calls.ringtone.uri, 'default');
    assert.equal(d.calls.vibrate, 'default');
    assert.equal(d.status.reactions, true);
    assert.equal(d.badge, 'open');
    assert.ok(clearsOnOpen(d));
  });

  it('dialog options are exactly what was asked for', () => {
    assert.deepEqual(VIBRATE_OPTIONS.map((o) => o.label), ['Off', 'Default', 'Short', 'Long']);
    assert.deepEqual(LIGHT_OPTIONS.map((o) => o.label), ['None', 'White', 'Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Purple']);
    assert.equal(lightHex('none'), null);
    for (const o of LIGHT_OPTIONS.slice(1)) assert.match(o.hex!, /^#[0-9A-F]{6}$/);
  });
});

describe('reading stored settings', () => {
  it('round-trips, and anything broken falls back to defaults', () => {
    const s = withS((x) => {
      x.reminders = true;
      x.groups.vibrate = 'long';
      x.groups.light = 'cyan';
      x.messages.tone = { uri: 'android.resource://app.pingup.mobile/raw/pingup_pop', title: 'Pop' };
      x.calls.ringtone = { uri: 'content://media/external/audio/media/42', title: 'My song' };
      x.badge = 'viewed';
    });
    assert.deepEqual(parseNotifySettings(JSON.stringify(s)), s);
    assert.deepEqual(parseNotifySettings(null), DEFAULT_NOTIFY_SETTINGS);
    assert.deepEqual(parseNotifySettings('{not json'), DEFAULT_NOTIFY_SETTINGS);
    const bad = parseNotifySettings(JSON.stringify({ messages: { vibrate: 'buzz', light: 'pink', tone: { uri: 'javascript:alert(1)' }, highPriority: 'yes' }, badge: 'x', reminders: 1 }));
    assert.deepEqual(bad, DEFAULT_NOTIFY_SETTINGS);
  });

  it('a partial object keeps the rest at defaults', () => {
    const s = parseNotifySettings(JSON.stringify({ calls: { vibrate: 'off' } }));
    assert.equal(s.calls.vibrate, 'off');
    assert.equal(s.calls.ringtone.uri, 'default');
    assert.equal(s.messages.highPriority, true);
  });
});

describe('Android channels', () => {
  it('one channel per category; the same settings give the same ids', () => {
    const specs = channelSpecs(DEFAULT_NOTIFY_SETTINGS);
    assert.deepEqual(specs.map((c) => c.base), ['msg', 'grp', 'call', 'status', 'other']);
    assert.deepEqual(ids(DEFAULT_NOTIFY_SETTINGS), ids(parseNotifySettings(JSON.stringify(DEFAULT_NOTIFY_SETTINGS))));
    for (const c of specs) assert.match(c.id, /^(msg|grp|call|status|other)_[0-9a-z]+$/);
    assert.equal(hash('abc'), hash('abc'));
    assert.notEqual(hash('abc'), hash('abd'));
  });

  it('Reset gives every channel a never-used id (Android would un-delete an old one with the phone’s changes)', () => {
    const base = ids(DEFAULT_NOTIFY_SETTINGS);
    const changed = withS((s) => { s.messages.vibrate = 'long'; s.badge = 'viewed'; });
    const r1 = resetNotify(changed);
    assert.deepEqual({ ...r1, epoch: 0 }, { ...DEFAULT_NOTIFY_SETTINGS, epoch: 0 });
    assert.equal(r1.badge, 'open');
    assert.equal(r1.messages.vibrate, 'default');
    for (const [k, id] of Object.entries(ids(r1))) assert.notEqual(id, base[k as keyof typeof base]);
    const r2 = resetNotify(r1);
    for (const [k, id] of Object.entries(ids(r2))) assert.notEqual(id, ids(r1)[k as keyof typeof base]);
    // the generation is kept when settings are saved and read back
    assert.deepEqual(ids(parseNotifySettings(JSON.stringify(r2))), ids(r2));
    assert.equal(parseNotifySettings(JSON.stringify({ epoch: -1 })).epoch, 0);
  });

  it('tone / vibrate / light / priority change the channel id; reactions don’t', () => {
    const base = ids(DEFAULT_NOTIFY_SETTINGS);
    assert.notEqual(ids(withS((s) => { s.messages.tone = { uri: 'none', title: 'None' }; })).msg, base.msg);
    assert.notEqual(ids(withS((s) => { s.messages.vibrate = 'short'; })).msg, base.msg);
    assert.notEqual(ids(withS((s) => { s.messages.light = 'blue'; })).msg, base.msg);
    assert.notEqual(ids(withS((s) => { s.messages.highPriority = false; })).msg, base.msg);
    const r = ids(withS((s) => { s.messages.reactions = false; }));
    assert.equal(r.msg, base.msg);
    // a messages change leaves the group channel alone
    assert.equal(ids(withS((s) => { s.messages.vibrate = 'long'; })).grp, base.grp);
    assert.notEqual(ids(withS((s) => { s.calls.ringtone = { uri: 'none', title: 'None' }; })).call, base.call);
  });

  it('channel contents follow the settings', () => {
    const s = withS((x) => { x.groups.highPriority = false; x.groups.vibrate = 'off'; x.groups.light = 'none'; x.calls.vibrate = 'long'; });
    const by = Object.fromEntries(channelSpecs(s).map((c) => [c.base, c]));
    assert.equal(by.msg.importance, 4);
    assert.equal(by.grp.importance, 3);
    assert.deepEqual(by.grp.vibration, []);
    assert.equal(by.grp.lightColor, null);
    assert.equal(by.msg.lightColor, '#FFFFFF');
    assert.equal(by.call.usage, 'ringtone');
    assert.equal(by.call.importance, 4);
    assert.deepEqual(by.call.vibration, vibrationPattern('long', true));
    assert.equal(by.msg.usage, 'notification');
  });

  it('vibration patterns: off is empty, short < default < long', () => {
    const total = (p: number[]) => p.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);
    assert.deepEqual(vibrationPattern('off'), []);
    assert.ok(total(vibrationPattern('short')) < total(vibrationPattern('default')));
    assert.ok(total(vibrationPattern('default')) < total(vibrationPattern('long')));
    for (const m of ['short', 'default', 'long'] as const) {
      assert.equal(vibrationPattern(m)[0], 0);
      assert.ok(vibrationPattern(m, true).length >= 4);
    }
  });
});

describe('routing pushes', () => {
  it('messages / groups / calls / status go to their channels', () => {
    const d = DEFAULT_NOTIFY_SETTINGS;
    assert.equal(channelFor(d, 'message', false), 'msg');
    assert.equal(channelFor(d, 'message', true), 'grp');
    assert.equal(channelFor(d, 'reaction', true), 'grp');
    assert.equal(channelFor(d, 'call', false), 'call');
    assert.equal(channelFor(d, 'group_call', true), 'call');
    assert.equal(channelFor(d, 'missed_call', false), 'other');
    assert.equal(channelFor(d, 'status_mention', false), 'status');
    assert.equal(channelFor(d, 'status_reaction', false), 'status');
    assert.equal(channelFor(d, 'unknown', false), null);
  });

  it('reaction notifications off → reactions not shown (per section)', () => {
    const s = withS((x) => { x.messages.reactions = false; x.status.reactions = false; });
    assert.equal(channelFor(s, 'reaction', false), null);
    assert.equal(channelFor(s, 'reaction', true), 'grp');
    assert.equal(channelFor(s, 'status_reaction', false), null);
    assert.equal(channelFor(s, 'message', false), 'msg');
  });

  it('native config: channels, every kind × group, locked chats, api url', () => {
    const s = withS((x) => { x.groups.reactions = false; });
    const c = nativeConfig(s, { locked: ['c1'], apiUrl: 'https://api.example.com/', ringMs: 35000 });
    assert.equal(c.apiUrl, 'https://api.example.com');
    assert.deepEqual(c.locked, ['c1']);
    assert.equal(Object.keys(c.routes).length, PUSH_KINDS.length * 2);
    assert.equal(c.routes.reaction_1, null);
    assert.equal(c.routes.reaction_0, 'msg');
    assert.equal(c.routes.message_1, 'grp');
    assert.equal(c.routes.call_0, 'call');
    assert.ok(c.channels.find((x) => x.base === 'call'));
  });
});

describe('what a notification says', () => {
  it('previews', () => {
    assert.equal(messagePreview('text', '  hi\n there '), 'hi there');
    assert.equal(messagePreview('image'), '📷 Photo');
    assert.equal(messagePreview('image', undefined, 'Beach!'), '📷 Beach!');
    assert.equal(messagePreview('image', undefined, 'secret', true), '📷 View once photo');
    assert.equal(messagePreview('video', undefined, undefined, true), '🎥 View once video');
    assert.equal(messagePreview('voice'), '🎤 Voice message');
    assert.equal(messagePreview('document', undefined, 'report.pdf'), '📄 report.pdf');
    assert.equal(messagePreview('poll', 'Lunch?'), '📊 Lunch?');
    assert.equal(messagePreview('text', 'x'.repeat(500)).length, 200);
  });

  it('reminders', () => {
    assert.equal(reminderText(0, 0), null);
    assert.deepEqual(reminderText(2, 0), { title: 'You have unread messages', body: '2 chats waiting for you on PingUp' });
    assert.equal(reminderText(1, 1)!.body, '1 chat and 1 missed call waiting for you on PingUp');
    assert.equal(reminderText(0, 1)!.title, 'You missed a call');
    assert.equal(reminderText(0, 3)!.title, 'You missed some calls');
  });
});

describe('bundled tones + native wiring', () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8')).expo;
  const notif = app.plugins.find((p: unknown) => Array.isArray(p) && p[0] === 'expo-notifications');

  it('every tone is a real WAV, listed in the expo-notifications plugin (→ Android raw resources)', () => {
    assert.ok(notif, 'expo-notifications plugin');
    const sounds: string[] = notif[1].sounds;
    for (const t of [...BUNDLED_TONES, ...BUNDLED_RINGTONES]) {
      assert.match(t.id, /^[a-z0-9_]+$/, 'raw resource names: lowercase, digits, _');
      const rel = `./assets/sounds/notify/${t.id}.wav`;
      assert.ok(sounds.includes(rel), `${rel} in app.json`);
      const buf = fs.readFileSync(path.join(ROOT, rel));
      assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
      assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
      assert.ok(buf.length > 4000 && buf.length < 400_000);
    }
    assert.equal(new Set(BUNDLED_TONES.map((t) => t.title)).size, BUNDLED_TONES.length);
    assert.equal(rawToneUri('app.pingup.mobile', 'pingup_pop'), 'android.resource://app.pingup.mobile/raw/pingup_pop');
    for (const f of ['tone-in.wav', 'tone-out.wav']) assert.ok(fs.existsSync(path.join(ROOT, 'assets/sounds', f)));
    assert.ok(fs.existsSync(path.join(ROOT, notif[1].icon)));
  });

  it('calls can ring over the lock screen; the push service replaces expo-notifications’ one', () => {
    assert.ok(app.android.permissions.includes('android.permission.USE_FULL_SCREEN_INTENT'));
    assert.ok(app.android.permissions.includes('android.permission.POST_NOTIFICATIONS'));
    assert.ok(app.plugins.includes('./plugins/withPushNotifications'));
    const manifest = fs.readFileSync(path.join(ROOT, 'modules/pingup-notify/android/src/main/AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /app\.pingup\.notify\.PingUpMessagingService/);
    assert.match(manifest, /com\.google\.firebase\.MESSAGING_EVENT/);
    // expo's own service is at priority -1; ours must not be lower
    assert.doesNotMatch(manifest, /android:priority="-/);
    const expo = fs.readFileSync(path.join(ROOT, 'node_modules/expo-notifications/android/src/main/AndroidManifest.xml'), 'utf8');
    assert.match(expo, /android:priority="-1"/);
  });

  it('google-services.json is only linked when it exists', () => {
    const plugin = require(path.join(ROOT, 'plugins/withPushNotifications.js'));
    const without = plugin({ android: {}, _internal: { projectRoot: path.join(ROOT, 'tests') } });
    assert.equal(without.android.googleServicesFile, undefined);
    const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pingup-gs-'));
    fs.writeFileSync(path.join(tmp, 'google-services.json'), '{}');
    const withFile = plugin({ android: {}, _internal: { projectRoot: tmp } });
    assert.equal(withFile.android.googleServicesFile, './google-services.json');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
