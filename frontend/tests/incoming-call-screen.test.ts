/// <reference types="node" />
/** WhatsApp-style calls on a locked phone with Vaanio closed: the native incoming-call screen, the hang-up push,
 *  Android 14's full-screen permission, and lock-screen message notifications. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setLocale, translate } from '@/i18n/core';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const MOD = 'modules/pingup-notify/android/src/main/';
const NATIVE = `${MOD}java/app/pingup/notify/`;
const LOCALES = ['en', 'hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'ml', 'pa'] as const;
const resDir = (l: string) => `${MOD}res/values${l === 'en' ? '' : `-${l}`}/`;
const stringKeys = (xml: string) => [...xml.matchAll(/<string name="([^"]+)"/g)].map((m) => m[1]).sort();

const manifest = read(`${MOD}AndroidManifest.xml`);
const activity = manifest.match(/<activity[^>]*IncomingCallActivity[^>]*\/>/)?.[0] ?? '';

describe('native incoming-call screen', () => {
  it('is declared over the lock screen, out of Recents, in its own task, not exported', () => {
    assert.ok(activity, 'IncomingCallActivity is in the module manifest');
    for (const attr of ['android:showWhenLocked="true"', 'android:turnScreenOn="true"', 'android:excludeFromRecents="true"', 'android:exported="false"'])
      assert.ok(activity.includes(attr), attr);
    assert.match(activity, /android:launchMode="(singleInstance|singleTop)"/);
    assert.match(activity, /android:taskAffinity="app\.pingup\.[a-z]+"/);
  });

  it('is what the call notification\'s full-screen intent opens; tapping the notification still opens the app', () => {
    const n = read(`${NATIVE}Notifier.kt`);
    assert.match(n, /val screen = callScreen\(ctx, call, /);
    assert.match(n, /setFullScreenIntent\(screen, true\)/);
    assert.match(n, /Intent\(ctx, IncomingCallActivity::class\.java\)/);
    assert.match(n, /\.setContentIntent\(open\)/);
    // still rings without the full-screen permission (heads-up + insistent)
    assert.ok(n.includes('Notification.FLAG_INSISTENT'));
    // a second copy of the same call is never posted: Android would stop the ringtone
    const show = n.slice(n.indexOf('fun showCall('), n.indexOf('fun silenceCall('));
    assert.match(show, /if \(isRinging\(ctx, callId\)\) \{ CallRinger\.resume\(callId\); return false \}/);
    assert.doesNotMatch(show, /setOnlyAlertOnce/);
    assert.ok(n.includes('setTimeoutAfter(ring)'));
  });

  it('Answer uses the notification\'s answer extras; Decline the push\'s decline token path', () => {
    const a = read(`${NATIVE}IncomingCallActivity.kt`);
    assert.match(a, /Notifier\.callIntent\(this, "answer", call\)/);
    assert.match(a, /NotifyActionReceiver\.ACTION_DECLINE/);
    assert.match(a, /Notifier\.declineUrl\(this, call\)/);
    assert.match(a, /putExtra\("token", call\.optString\("token"\)\)/);
    // answering stops the ring but keeps this screen until the app is up over the lock screen
    assert.match(a, /callOver\(this, callId, closeScreen = false\)/);
    assert.match(read(`${NATIVE}CallWindow.kt`), /IncomingCallActivity\.handedOff\(\)/);
  });

  it('closes when the ring stops, and never opens for a ring that already ended', () => {
    const n = read(`${NATIVE}Notifier.kt`);
    assert.match(n, /if \(closeScreen\) IncomingCallActivity\.dismiss\(callId\)/);
    const a = read(`${NATIVE}IncomingCallActivity.kt`);
    assert.match(a, /getString\("ringing", null\) != id/);
    assert.match(a, /EXTRA_UNTIL/);
  });

  it('the app opens over the lock screen before JavaScript starts (autolinked lifecycle listener)', () => {
    const p = read(`${NATIVE}PingUpNotifyPackage.kt`);
    // expo-modules-autolinking picks up *Package.kt files that import this interface
    assert.match(p, /import expo\.modules\.core\.interfaces\.Package\b/);
    assert.match(p, /createReactActivityLifecycleListeners/);
    assert.match(p, /if \(savedInstanceState == null && fromCall\(activity\.intent\)\) opened\(activity, activity\.intent\)/);
    assert.match(p, /CallWindow\.open\(a, answer\)/);
  });

  it('silenced unknown callers never get the screen (no notification is posted at all)', () => {
    const svc = read(`${NATIVE}PingUpMessagingService.kt`);
    const call = svc.slice(svc.indexOf('"call" -> {'), svc.indexOf('"group_call" -> {'));
    assert.ok(call.indexOf('silenceCall') >= 0 && call.indexOf('silenceCall') < call.indexOf('showCall'));
  });

  it('caller hangs up: the ring and screen stop first, then one missed-call notification per call', () => {
    const svc = read(`${NATIVE}PingUpMessagingService.kt`);
    const missed = svc.slice(svc.indexOf('"missed_call" -> {'), svc.indexOf('"call_event" ->'));
    assert.ok(missed.indexOf('Notifier.callOver(') >= 0 && missed.indexOf('Notifier.callOver(') < missed.indexOf('showMissedCall'));
    assert.match(missed, /showMissedCall\(ctx, if \(d\["group"\] == "1"\) title else person, d\["media"\] \?: "voice", d\["group"\] == "1", d\["callId"\]\)/);
    const n = read(`${NATIVE}Notifier.kt`);
    assert.match(n, /if \(wasMissed\(ctx, callId\)\) return/);
    // a late ring push for a call that is already over doesn't ring
    assert.match(n, /if \(!call\.optBoolean\("again"\) && \(wasMissed\(ctx, callId\) \|\| isOver\(ctx, callId\)\)\) return/);
    // answered, declined or ended here: noted in one place, so every way of stopping the ring counts
    for (const f of ['CallTelecom', 'IncomingCallActivity', 'NotifyActionReceiver', 'PingUpMessagingService']) assert.match(read(`${NATIVE}${f}.kt`), /Notifier\.callOver\(/, f);
    // the running app passes the call id too
    assert.match(read('src/lib/nativeNotify.ts'), /showMissedCall\(name, media, callId \?\? null\)/);
    assert.match(read('src/lib/notifier.ts'), /nativeNotify\.showMissedCall\(title, media \?\? 'voice', callId\)/);
  });

  it('the screen counts as "not in front": pushes under it still notify', () => {
    assert.match(read(`${NATIVE}Notifier.kt`), /IMPORTANCE_FOREGROUND && !IncomingCallActivity\.showing/);
  });

  it('its texts exist in all 10 languages (same keys in every pingup_calls.xml)', () => {
    const en = stringKeys(read(`${resDir('en')}pingup_calls.xml`));
    for (const k of ['pingup_call_screen_voice', 'pingup_call_screen_video', 'pingup_call_screen_group_voice', 'pingup_call_screen_group_video', 'pingup_call_answer', 'pingup_call_decline'])
      assert.ok(en.includes(k), k);
    for (const l of LOCALES) {
      const xml = read(`${resDir(l)}pingup_calls.xml`);
      assert.deepEqual(stringKeys(xml), en, l);
      if (l !== 'en') assert.ok(!xml.includes('>Vaanio voice call<'), `${l} is translated`);
    }
  });
});

describe('Android 14+ full-screen permission', () => {
  it('no new dangerous or Play-restricted permission', () => {
    const android = JSON.parse(read('app.json')).expo.android as { permissions?: string[]; blockedPermissions?: string[] };
    const asked = JSON.stringify(android.permissions ?? []) + manifest + read('plugins/withPingUpCalls.js');
    // MANAGE_OWN_CALLS / FOREGROUND_SERVICE_PHONE_CALL are normal permissions for Telecom (see call-telecom.test.ts)
    for (const bad of ['SYSTEM_ALERT_WINDOW', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'READ_PHONE_STATE'])
      assert.ok(!asked.includes(bad), bad);
    // a library can't sneak the overlay permission in either
    assert.ok(android.blockedPermissions?.includes('android.permission.SYSTEM_ALERT_WINDOW'));
    assert.ok(manifest.includes('android.permission.USE_FULL_SCREEN_INTENT'));
  });

  it('asked once: in the permissions step for new installs, and once more for updated ones; Settings keeps a row', () => {
    const perms = read('src/lib/appPermissions.ts');
    assert.match(perms, /case 'fullScreen':/);
    assert.match(perms, /openFullScreenIntentSettings\(\)/);
    assert.match(perms, /Number\(Platform\.Version\) >= 34/);
    assert.match(read('src/app/permissions.tsx'), /onboarding\.permFullScreen/);
    assert.match(read('src/components/Banners.tsx'), /fullScreenAskDue\(\)/);
    assert.match(read('src/app/notifications.tsx'), /openFullScreenIntentSettings\(\)/);
  });

  it('its explanation is translated in every language', () => {
    const en = (setLocale('en'), translate('onboarding.permFullScreenWhy'));
    assert.match(en, /lock screen/);
    for (const l of LOCALES) {
      setLocale(l);
      const title = translate('onboarding.permFullScreen');
      const why = translate('onboarding.permFullScreenWhy');
      assert.ok(title && title !== 'permFullScreen', l);
      if (l !== 'en') assert.notEqual(why, en, `${l} is translated`);
    }
    setLocale('en');
  });
});

describe('messages on the lock screen with Vaanio closed', () => {
  const n = read(`${NATIVE}Notifier.kt`);
  const chat = n.slice(n.indexOf('fun showChat('), n.indexOf('private const val K_SHOWN'));

  it('private on the lock screen, with a public version that names nobody', () => {
    assert.match(chat, /setVisibility\(NotificationCompat\.VISIBILITY_PRIVATE\)\s*\.setPublicVersion\(/);
    assert.match(chat, /setContentTitle\("Vaanio"\)\.setContentText\(newCount\)(\.setNumber\(unread\))?\.build\(\)/);
  });

  it('a locked chat never shows who or what', () => {
    const start = chat.indexOf('if (locked) {');
    assert.ok(start > 0);
    const locked = chat.slice(start, chat.indexOf('} else {', start));
    assert.match(locked, /setContentTitle\("Vaanio"\)/);
    assert.match(locked, /openLink\(ctx, "chats"/);
    assert.ok(!/setContentTitle\(title\)|setContentText\(text\)/.test(locked));
  });

  it('alerts (high priority, message category); Reply and Mark as read work with Vaanio closed', () => {
    assert.match(chat, /PRIORITY_HIGH/);
    assert.match(chat, /CATEGORY_MESSAGE/);
    assert.match(chat, /ACTION_MARK_READ/);
    const receiver = read(`${NATIVE}NotifyActionReceiver.kt`);
    assert.match(receiver, /ACTION_MARK_READ -> intent\.getStringExtra\("chatId"\)\?\.takeIf \{ SAFE_ID\.matches\(it\) \}\?\.let \{\s+Notifier\.markReadLater/);
    // the receiver is declared (not exported), so it runs without the app's JavaScript
    assert.match(manifest, /NotifyActionReceiver"\s+android:exported="false"/);
  });

  it('push and running app never alert twice for one message (and can\'t race)', () => {
    assert.match(n, /@Synchronized\s+fun showChat\(/);
    assert.match(chat, /wasShown\(ctx, messageId\)\) return/);
    const svc = read(`${NATIVE}PingUpMessagingService.kt`);
    // reactions too: one line per reaction, replaced quietly by the decrypted one
    assert.match(svc, /val mid = d\["mid"\]\?\.takeIf \{ it\.isNotEmpty\(\) && it\.length <= 64 \}/);
  });
});
