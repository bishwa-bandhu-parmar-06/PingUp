/// <reference types="node" />
/** Incoming calls on a locked phone / with Vaanio swiped away, like WhatsApp: a short foreground service rings,
 *  the caller sees "Ringing", the lock-screen call screen has real buttons, and Answer goes straight into the call. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setLocale, translate } from '@/i18n/core';
import { ANSWER_WAIT_MS, answerRoute, incomingShouldClose } from '@/lib/callLaunchCore';
import { hasLockScreenPermission } from '@/lib/backgroundHelpCore';
import { callCapabilities } from '@/lib/callCapsCore';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(__dirname, '..', p));
const MOD = 'modules/pingup-notify/android/src/main/';
const NATIVE = `${MOD}java/app/pingup/notify/`;
const LOCALES = ['en', 'hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'ml', 'pa'] as const;
const resDir = (l: string) => `${MOD}res/values${l === 'en' ? '' : `-${l}`}/`;
const manifest = read(`${MOD}AndroidManifest.xml`);
const ringer = read(`${NATIVE}CallRinger.kt`);
const notifier = read(`${NATIVE}Notifier.kt`);
const showCall = notifier.slice(notifier.indexOf('fun showCall('), notifier.indexOf('fun silenceCall('));
const UUID_A = '0b9c7a52-3c41-4a4f-9f5e-4d1b2a3c4d5e';
const UUID_B = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';

describe('CallRinger: the ring comes from a phoneCall foreground service', () => {
  it('is declared in the module manifest as a phoneCall service, not exported, with its normal permissions', () => {
    const svc = manifest.match(/<service[^>]*CallRinger[^>]*\/>/)?.[0] ?? '';
    assert.ok(svc, 'CallRinger service declared');
    assert.ok(svc.includes('android:foregroundServiceType="phoneCall"'));
    assert.ok(svc.includes('android:exported="false"'));
    for (const p of ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_PHONE_CALL', 'MANAGE_OWN_CALLS'])
      assert.match(manifest, new RegExp(`android\\.permission\\.${p}"`), p);
  });

  it('no dangerous or Play-restricted permission anywhere', () => {
    const all = manifest + read('plugins/withPingUpCalls.js') + JSON.stringify(JSON.parse(read('app.json')).expo.android.permissions ?? []);
    for (const bad of ['READ_PHONE_STATE', 'SYSTEM_ALERT_WINDOW', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS']) assert.ok(!all.includes(bad), bad);
  });

  it('plays the ringtone as a ringtone, looping, with transient focus and a repeating vibration', () => {
    assert.match(ringer, /setUsage\(AudioAttributes\.USAGE_NOTIFICATION_RINGTONE\)/);
    assert.match(ringer, /isLooping = true/);
    assert.match(ringer, /AUDIOFOCUS_GAIN_TRANSIENT/);
    assert.match(ringer, /VibrationEffect\.createWaveform\(pattern, 0\)/);
    assert.match(ringer, /VibrationAttributes\.USAGE_RINGTONE/);
    // a tone that can't be read falls back to the phone's default ringtone
    assert.match(ringer, /play\(app, Settings\.System\.DEFAULT_RINGTONE_URI\)/);
    assert.match(ringer, /FOREGROUND_SERVICE_TYPE_PHONE_CALL/);
  });

  it('respects the ringer switch and Do Not Disturb (silent: nothing; vibrate: vibration only)', () => {
    const decide = ringer.slice(ringer.indexOf('fun decide('), ringer.indexOf('fun of('));
    assert.match(decide, /blocked \|\| dnd -> false to false/);
    assert.match(decide, /RINGER_MODE_SILENT -> false to false/);
    assert.match(decide, /RINGER_MODE_VIBRATE -> false to true/);
    assert.match(decide, /else -> hasSound to vibrates/);
    // the sound is the call channel's (the user's Vaanio ringtone, or what they picked in the phone's settings)
    assert.match(ringer, /sound = ch\.sound/);
    assert.match(ringer, /INTERRUPTION_FILTER_ALL/);
  });

  it('starting it can never crash: a refused start rings directly, then by the channel as before', () => {
    assert.match(ringer, /catch \(_: Exception\) \{\s*\/\/ e\.g\. ForegroundServiceStartNotAllowedException/);
    assert.match(showCall, /CallRinger\.start\(ctx, callId, q, plan, ring\) \|\| CallRinger\.ringDirect\(ctx, callId, plan, ring\)/);
    assert.match(showCall, /build\(loud\)\.also \{ it\.flags = it\.flags or Notification\.FLAG_INSISTENT \}/);
    // always foreground first in onStartCommand (Android closes the app otherwise)
    const start = ringer.slice(ringer.indexOf('override fun onStartCommand'), ringer.indexOf('internal fun foreground'));
    assert.ok(start.indexOf('foreground(') < start.indexOf('finish()'));
  });

  it('never rings twice: its notification uses the quiet channel; the in-app ringtone pauses it', () => {
    assert.match(ringer, /setSound\(null, null\)/);
    assert.match(ringer, /enableVibration\(false\)/);
    assert.match(ringer, /IMPORTANCE_HIGH/);
    // the open app rings: a quiet notification, and CallRinger holds the call so leaving the app hands it over
    assert.match(showCall, /if \(CallRinger\.appRings\) \{[\s\S]*?val q = build\(quiet\)[\s\S]*?CallRinger\.hold\(ctx, callId, plan, ring\)[\s\S]*?n = q/);
    const mod = read(`${NATIVE}PingUpNotifyModule.kt`);
    assert.match(mod, /if \(ringtone && loop\) CallRinger\.appRinging\(true\)/);
    assert.match(mod, /CallRinger\.appRinging\(false\)/);
    // during a Vaanio call: call waiting (no ring, no full screen); another app's call: no ringtone over it
    assert.match(showCall, /waitingAlert\(CallAudio\.inCall && CallEvents\.jsAlive, appInForeground\(ctx\)\)/);
    assert.match(showCall, /else if \(!CallTelecom\.otherCallActive\(ctx\)\)/);
    // the open app doesn't ring for a call already answered from the notification
    const js = read('src/lib/notifier.ts');
    assert.match(js, /if \(pendingAnswer === c\.callId\) return;/);
  });

  it('stops at once on answer, decline, hang-up, cancel and timeout', () => {
    const cancel = notifier.slice(notifier.indexOf('fun cancelCall('), notifier.indexOf('fun callOver('));
    assert.match(cancel, /CallRinger\.stop\(callId\)/);
    // callOver goes through cancelCall
    assert.match(notifier.slice(notifier.indexOf('fun callOver(')), /cancelCall\(ctx, callId, closeScreen\)/);
    assert.match(read(`${NATIVE}IncomingCallActivity.kt`), /Notifier\.callOver\(this, callId, closeScreen = false\)/);
    assert.match(read(`${NATIVE}NotifyActionReceiver.kt`), /Notifier\.callOver\(context, callId\)/);
    const svc = read(`${NATIVE}PingUpMessagingService.kt`);
    assert.match(svc.slice(svc.indexOf('"missed_call" -> {')), /Notifier\.callOver\(ctx, d\["callId"\]\)/);
    assert.match(ringer, /Runnable \{ ringingId\?\.let \{ id -> app\?\.let \{ Notifier\.cancelCall\(it, id\) \} \} \}/);
    assert.match(ringer, /STOP_FOREGROUND_REMOVE/);
    // the incoming-call screen is told before anything shows
    assert.ok(showCall.indexOf('putString("ringing", callId)') < showCall.indexOf('CallRinger.start('));
    // the call notification has no tag, so the service's notification is the same one (no second row)
    assert.match(showCall, /notify\(ctx, null, CALL_ID, shown\)/);
    assert.match(ringer, /ServiceCompat\.startForeground\(this, Notifier\.CALL_ID, n, type\)/);
  });

  it('silenced unknown callers never reach the ringer', () => {
    const svc = read(`${NATIVE}PingUpMessagingService.kt`);
    const call = svc.slice(svc.indexOf('"call" -> {'), svc.indexOf('"group_call" -> {'));
    assert.ok(call.indexOf('silenceCall') >= 0 && call.indexOf('silenceCall') < call.indexOf('showCall'));
  });
});

describe('caller sees "Ringing" while Vaanio is closed or the phone locked', () => {
  it('the ring push answers the server natively, off the main thread, with one retry', () => {
    const svc = read(`${NATIVE}PingUpMessagingService.kt`);
    const call = svc.slice(svc.indexOf('"call" -> {'), svc.indexOf('"group_call" -> {'));
    assert.match(call, /if \(Notifier\.showCall\(ctx, call, .+\)\) RingReceipt\.send\(ctx, call\)/);
    const r = read(`${NATIVE}RingReceipt.kt`);
    assert.match(r, /\/api\/v1\/calls\/\$\{Uri\.encode\(callId\)\}\/ringing-from-push/);
    assert.match(r, /Thread\(/);
    assert.match(r, /connectTimeout = 4_000/);
    assert.match(r, /Thread\.sleep\(1_500\)/);
    assert.match(r, /put\("token", token\)/);
    assert.match(r, /if \(call\.optBoolean\("group"\)\) return/);
  });

  it('the server endpoint reuses the decline token check and the limiter', () => {
    const routes = read('../backend/src/routes/index.ts');
    assert.match(routes, /r\.post\('\/calls\/:id\/ringing-from-push', (limit\.refresh|\.\.\.limit\.callPush\()/);
    const svc = read('../backend/src/services/call.service.ts');
    const fn = svc.slice(svc.indexOf('ringingFromPush('), svc.indexOf('redeliver('));
    assert.match(fn, /verifyDeclineToken\(/);
    assert.match(fn, /'call:ringing'/);
  });
});

describe('lock-screen call screen', () => {
  it('has real icons: handset, hang-up handset, camera for video', () => {
    for (const d of ['pingup_ic_call', 'pingup_ic_call_end', 'pingup_ic_videocam']) {
      const f = `${MOD}res/drawable/${d}.xml`;
      assert.ok(exists(f), f);
      const xml = read(f);
      assert.match(xml, /<vector/);
      assert.match(xml, /android:width="32dp"/);
      assert.match(xml, /#FFFFFFFF/);
    }
    assert.match(read(`${MOD}res/drawable/pingup_ic_call_end.xml`), /android:rotation="135"/);
    const a = read(`${NATIVE}IncomingCallActivity.kt`);
    assert.match(a, /R\.drawable\.pingup_ic_call_end/);
    assert.match(a, /if \(video\) R\.drawable\.pingup_ic_videocam else R\.drawable\.pingup_ic_call/);
    assert.match(a, /setImageResource\(icon\)/);
    // labels stay for TalkBack
    assert.match(a, /contentDescription = label/);
    assert.match(a, /getString\(R\.string\.pingup_call_decline\)/);
    assert.match(a, /getString\(R\.string\.pingup_call_answer\)/);
  });

  it('pulses unless the phone turned animations off; Answer shows "Connecting call…"', () => {
    const a = read(`${NATIVE}IncomingCallActivity.kt`);
    assert.match(a, /ValueAnimator\.areAnimatorsEnabled\(\)/);
    assert.match(a, /ANIMATOR_DURATION_SCALE/);
    assert.match(a, /if \(animationsOn\(\)\)/);
    assert.match(a, /status\?\.text = getString\(R\.string\.pingup_call_connecting\)/);
  });

  it('its quiet channel name exists in all 10 languages', () => {
    for (const l of LOCALES) {
      const xml = read(`${resDir(l)}pingup_ringer.xml`);
      assert.match(xml, /<string name="pingup_call_channel_ringing">[^<]+<\/string>/, l);
      if (l !== 'en') assert.ok(!xml.includes('>Ringing calls<'), `${l} is translated`);
    }
    assert.match(notifier, /CallRinger\.QUIET_CHANNEL -> ctx\.getString\(R\.string\.pingup_call_channel_ringing\)/);
  });
});

describe('Answer goes straight into the call', () => {
  it('a 1-to-1 Answer opens the call screen in "Connecting…"', () => {
    const r = answerRoute({ action: 'answer', callId: UUID_A, callerId: UUID_B, media: 'video' });
    assert.deepEqual(r, { pathname: '/call/incoming', params: { id: UUID_B, media: 'video', callId: UUID_A, answer: '1' } });
    assert.equal(answerRoute({ action: 'answer', callId: UUID_A, callerId: UUID_B, media: 'x' })?.params.media, 'voice');
  });

  it('nothing else is an answer route: a tap, a group call, bad ids, nothing', () => {
    assert.equal(answerRoute({ action: 'open', callId: UUID_A, callerId: UUID_B, media: 'voice' }), null);
    assert.equal(answerRoute({ action: 'answer', callId: UUID_A, callerId: UUID_B, media: 'voice', group: true }), null);
    assert.equal(answerRoute({ action: 'answer', callId: '../x', callerId: UUID_B, media: 'voice' }), null);
    assert.equal(answerRoute({ action: 'answer', callId: UUID_A, callerId: '', media: 'voice' }), null);
    assert.equal(answerRoute(null), null);
  });

  it('the answering screen waits for the call instead of closing; closes once it rang and stopped', () => {
    const base = { callId: UUID_A, ringing: false, handled: false, answering: true, rang: false };
    assert.equal(incomingShouldClose(base), false);
    assert.equal(incomingShouldClose({ ...base, rang: true }), true);
    assert.equal(incomingShouldClose({ ...base, answering: false }), true);
    assert.equal(incomingShouldClose({ ...base, ringing: true }), false);
    assert.equal(incomingShouldClose({ ...base, handled: true, rang: true }), false);
    assert.equal(incomingShouldClose({ ...base, callId: null }), false);
    assert.ok(ANSWER_WAIT_MS >= 10_000 && ANSWER_WAIT_MS <= 30_000);
  });

  it('cold start: the first route is the call, read before the router decides (never the chats)', () => {
    const idx = read('src/app/index.tsx');
    assert.match(idx, /useState\(\(\) => answerRoute\(launchCallAction\(\)\)\)/);
    assert.ok(idx.indexOf('router.replace(answer)') > 0 && idx.indexOf('router.replace(answer)') < idx.indexOf("router.replace('/chats')"));
    assert.match(idx, /if \(answer\) return <View/);
    assert.match(read('src/lib/notifier.ts'), /export function launchCallAction\(\)/);
  });

  it('warm start: the Answer event opens the call screen at once', () => {
    const b = read('src/components/Banners.tsx');
    assert.match(b, /nativeNotify\.onCallAction\(\(a\) => \{\s*const route = answerRoute\(a\);/);
  });

  it('Answer keeps the "Connecting call…" cover up even when unlocked, until the call screen is up', () => {
    assert.match(read(`${NATIVE}CallWindow.kt`), /if \(answer \|\| locked\(a\)\) cover\(a\)/);
    assert.match(read(`${NATIVE}PingUpNotifyPackage.kt`), /CallWindow\.open\(a, answer\)/);
    assert.match(read(`${NATIVE}PingUpNotifyModule.kt`), /CallWindow\.open\(it, action == "answer"\)/);
  });

  it('the incoming screen in answering mode shows Connecting and answers when the call arrives', () => {
    const s = read('src/app/call/incoming.tsx');
    assert.match(s, /const answering = params\.answer === '1'/);
    assert.match(s, /answering \? t\('calls\.connecting'\)/);
    assert.match(s, /consumePendingAnswer\(callId\)\) void accept\(\)/);
  });
});

describe('Xiaomi: Show on lock screen', () => {
  it('only Xiaomi / Redmi / POCO get the extra row', () => {
    for (const m of ['Xiaomi', 'redmi', 'POCO ']) assert.equal(hasLockScreenPermission(m), true, m);
    for (const m of ['samsung', 'google', '']) assert.equal(hasLockScreenPermission(m), false, m);
  });

  it('opens MIUI Other permissions for Vaanio, falling back to App info; never crashes', () => {
    const mod = read(`${NATIVE}PingUpNotifyModule.kt`);
    assert.match(mod, /com\.miui\.permcenter\.permissions\.PermissionsEditorActivity/);
    assert.match(mod, /putExtra\("extra_pkgname", context\.packageName\)/);
    const fn = mod.slice(mod.indexOf('Function("openLockScreenPermissions")'), mod.indexOf('Function("openAppDetails")'));
    assert.match(fn, /try \{/);
    assert.match(fn, /catch \(_: Exception\)/);
    assert.match(read('src/lib/backgroundHelp.ts'), /if \(!mod\?\.openLockScreenPermissions\?\.\(\)\) mod\?\.openAppDetails\?\.\(\)/);
    assert.match(read('src/app/notifications.tsx'), /backgroundHelp\.openLockScreen\(\)/);
  });

  it('its texts are translated in all 10 languages', () => {
    setLocale('en');
    const en = translate('notify.bgLockScreenSub');
    assert.match(en, /Show on Lock screen/);
    for (const l of LOCALES) {
      setLocale(l);
      const title = translate('notify.bgLockScreen');
      assert.ok(title && title !== 'bgLockScreen', l);
      if (l !== 'en') assert.notEqual(translate('notify.bgLockScreenSub'), en, `${l} is translated`);
    }
    setLocale('en');
  });
});

describe('works on every phone: capabilities by Android version and maker', () => {
  it('the API matrix (24, 26, 28, 29 Redmi 9A, 31, 33, 34 Samsung A04)', () => {
    const c = (sdk: number, maker = 'google') => callCapabilities(sdk, maker);
    assert.deepEqual([24, 26, 28, 29, 31, 33, 34].map((s) => c(s).channels), [false, true, true, true, true, true, true]);
    assert.deepEqual([24, 26, 28, 29, 31, 33, 34].map((s) => c(s).typedPhoneCallService), [false, false, false, true, true, true, true]);
    assert.deepEqual([24, 26, 28, 29, 31, 33, 34].map((s) => c(s).phoneCallServicePermission), [false, false, false, false, false, false, true]);
    assert.deepEqual([24, 26, 28, 29, 31, 33, 34].map((s) => c(s).fullScreenPermission), [false, false, false, false, false, false, true]);
    assert.deepEqual([24, 26, 28, 29, 31, 33, 34].map((s) => c(s).telecom), [false, false, true, true, true, true, true]);
    assert.deepEqual([24, 26, 28, 29, 31, 33, 34].map((s) => c(s).backgroundStartLimits), [false, false, false, false, true, true, true]);
    assert.deepEqual([24, 26, 28, 29, 31, 33, 34].map((s) => c(s).vibrator), ['vibratorService', 'vibratorService', 'vibratorService', 'vibratorService', 'vibratorManager', 'vibratorManager', 'vibratorManager']);
    assert.deepEqual([24, 26, 31, 33].map((s) => c(s).vibrationUsage), ['legacyPattern', 'audioAttributes', 'audioAttributes', 'vibrationAttributes']);
    assert.deepEqual([24, 26].map((s) => c(s).focus), ['stream', 'request']);
    assert.deepEqual([24, 26, 28].map((s) => c(s).overLock), ['windowFlags', 'windowFlags', 'activity']);
    for (const s of [24, 29, 34]) {
      assert.equal(c(s).ringer, 'mediaPlayer', 'loops on every version (Ringtone.isLooping is 28+)');
      assert.equal(c(s).directRingFallback, true);
    }
  });

  it('Redmi 9A (API 29, MIUI) and Samsung A04 (API 34, One UI) get their own phone steps', () => {
    const redmi = callCapabilities(29, 'Xiaomi');
    assert.deepEqual(redmi.oemSteps, ['autostart', 'miuiLockScreen']);
    assert.equal(redmi.typedPhoneCallService, true);
    assert.equal(redmi.phoneCallServicePermission, false);
    const samsung = callCapabilities(34, 'samsung');
    assert.deepEqual(samsung.oemSteps, ['samsungNeverSleep']);
    assert.equal(samsung.fullScreenPermission, true);
    assert.deepEqual(callCapabilities(33, 'Google').oemSteps, []);
  });

  it('the native code uses the same version gates', () => {
    assert.match(ringer, /SDK_INT >= 29\) ServiceInfo\.FOREGROUND_SERVICE_TYPE_PHONE_CALL else 0/);
    assert.match(ringer, /SDK_INT >= 34 && !has\(Manifest\.permission\.FOREGROUND_SERVICE_PHONE_CALL\)/);
    assert.match(ringer, /SDK_INT >= 31\) ctx\.getSystemService\(VibratorManager::class\.java\)/);
    assert.match(ringer, /SDK_INT >= 33 -> v\.vibrate\(VibrationEffect\.createWaveform\(pattern, 0\), VibrationAttributes/);
    assert.match(ringer, /else -> @Suppress\("DEPRECATION"\) v\.vibrate\(pattern, 0, ATTRS\)/);
    assert.match(ringer, /if \(Build\.VERSION\.SDK_INT >= 26\) \{\s*val r = AudioFocusRequest/);
    assert.match(ringer, /if \(Build\.VERSION\.SDK_INT < 26\) return QUIET_CHANNEL/);
    assert.match(read(`${NATIVE}CallTelecom.kt`), /MIN_SDK = 28/);
    assert.match(read(`${NATIVE}IncomingCallActivity.kt`), /SDK_INT >= Build\.VERSION_CODES\.O_MR1/);
    assert.match(read(`${NATIVE}PingUpNotifyModule.kt`), /if \(Build\.VERSION\.SDK_INT < 34\) true else/);
    // CallStyle falls back to plain Answer / Decline actions
    assert.match(showCall, /CallStyle\.forIncomingCall[\s\S]*?catch \(_: Exception\)[\s\S]*?addAction\(0, ctx\.getString\(R\.string\.pingup_call_answer\)/);
  });

  it('Samsung "Never sleeping apps" texts are translated in all 10 languages', () => {
    setLocale('en');
    const en = translate('notify.bgSamsungSleepSub');
    assert.match(en, /Never sleeping apps/);
    for (const l of LOCALES) {
      setLocale(l);
      assert.ok(translate('notify.bgSamsungSleep') !== 'bgSamsungSleep', l);
      if (l !== 'en') assert.notEqual(translate('notify.bgSamsungSleepSub'), en, l);
    }
    setLocale('en');
  });
});
