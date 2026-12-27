/// <reference types="node" />
/** Calls with Vaanio closed, the phone locked, or in Silent / Vibrate / Do Not Disturb: the ring follows the phone's
 *  rules in the open app and natively, lasts only until the server's deadline, and old notification taps never replay. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AUDIO_MODE, CALL_ACTION_MAX_AGE_MS, CALL_ACTION_SEEN_TTL_MS, DEFAULT_RING_MS, callActionKey, callActionStale, dndBlocks,
  localRingUntil, noteRingUntil, parseRingUntil, ringDecision, ringLeftMs, ringWindowMs, toneAllowed, waitingAlert, type SoundState,
} from '@/lib/ringRulesCore';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const MOD = 'modules/pingup-notify/android/src/main/';
const NATIVE = `${MOD}java/app/pingup/notify/`;
const LOCALES = ['en', 'hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'ml', 'pa'] as const;
const ringer = read(`${NATIVE}CallRinger.kt`);
const notifier = read(`${NATIVE}Notifier.kt`);
const mod = read(`${NATIVE}PingUpNotifyModule.kt`);
const showCall = notifier.slice(notifier.indexOf('fun showCall('), notifier.indexOf('fun silenceCall('));
const js = read('src/lib/notifier.ts');
const slice = (s: string, from: string, to: string) => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from) + from.length));

describe('ring rules: ringer switch, Do Not Disturb, the call channel', () => {
  const base = { ringerMode: 'normal' as const, filter: 'all' as const, priorityAllows: false, blocked: false, hasSound: true, vibrates: true };

  it('normal: the channel decides; silent: nothing; vibrate: vibration only (even with vibration off)', () => {
    assert.deepEqual(ringDecision(base), { sound: true, vibrate: true });
    assert.deepEqual(ringDecision({ ...base, vibrates: false }), { sound: true, vibrate: false });
    assert.deepEqual(ringDecision({ ...base, hasSound: false }), { sound: false, vibrate: true });
    assert.deepEqual(ringDecision({ ...base, ringerMode: 'silent' }), { sound: false, vibrate: false });
    assert.deepEqual(ringDecision({ ...base, ringerMode: 'vibrate', vibrates: false }), { sound: false, vibrate: true });
    assert.deepEqual(ringDecision({ ...base, blocked: true }), { sound: false, vibrate: false });
  });

  it('DND: alarms-only and total silence never ring; priority-only rings only callers it lets in', () => {
    assert.equal(dndBlocks('all', false), false);
    assert.equal(dndBlocks('unknown', false), false);
    assert.equal(dndBlocks('alarms', true), true);
    assert.equal(dndBlocks('none', true), true);
    assert.equal(dndBlocks('priority', false), true);
    assert.equal(dndBlocks('priority', true), false);
    assert.deepEqual(ringDecision({ ...base, filter: 'priority', priorityAllows: true }), { sound: true, vibrate: true });
    assert.deepEqual(ringDecision({ ...base, filter: 'priority' }), { sound: false, vibrate: false });
    assert.deepEqual(ringDecision({ ...base, filter: 'priority', priorityAllows: true, ringerMode: 'vibrate' }), { sound: false, vibrate: true });
  });

  it('native RingPlan uses the same rules and asks DND about a saved contact (matchesCallFilter, policy fallback)', () => {
    const dnd = slice(ringer, 'fun dndBlocks(', 'fun priorityAllows(');
    assert.match(dnd, /INTERRUPTION_FILTER_ALARMS, NotificationManager\.INTERRUPTION_FILTER_NONE -> true/);
    assert.match(dnd, /INTERRUPTION_FILTER_PRIORITY -> !priorityAllows/);
    const allows = slice(ringer, 'fun priorityAllows(', 'fun of(');
    assert.match(allows, /SDK_INT >= 33 && caller != null && nm\.matchesCallFilter\(caller\)/);
    assert.match(allows, /PRIORITY_CATEGORY_CALLS/);
    assert.match(allows, /PRIORITY_SENDERS_ANY/);
    assert.match(ringer, /dndBlocks\(filter, filter == NotificationManager\.INTERRUPTION_FILTER_PRIORITY && priorityAllows\(nm, caller\)\)/);
    // vibrate mode with the call vibration off still vibrates
    assert.match(ringer, /RINGER_MODE_VIBRATE -> false to true/);
    assert.match(ringer, /if \(v\) vibration \?: DEFAULT_VIBRATION else null/);
  });

  it('the call notification carries a saved contact\'s tel: uri (DND "calls from contacts"); numbers stay on the phone', () => {
    assert.match(showCall, /val tel = callerUri\(ctx, call\.optString\("callerId"\)\)/);
    assert.match(showCall, /setUri\(tel\.toString\(\)\)/);
    assert.match(showCall, /RingPlan\.of\(ctx, loud, tel\)/);
    assert.match(notifier, /Uri\.parse\("tel:\$tel"\)/);
    assert.match(mod, /Function\("setCallerNumbers"\)/);
    assert.match(js, /for \(const r of contactsStore\.get\(\)\.book\?\.onPingUp \?\? \[\]\) if \(r\.number\) map\[r\.user\.id\] = r\.number;/);
    assert.match(js, /nativeNotify\.setCallerNumbers\(\{\}\)/, 'cleared on sign-out');
    // the prefs file never leaves the phone (backup rules only include the encrypted chat backup)
    assert.doesNotMatch(read('plugins/withPingUpBackupRules.js'), /sharedpref/);
  });
});

describe('the ring in the open app follows the same rules', () => {
  it('rings natively with the call channel\'s sound (same source as the closed app), looping on every Android version', () => {
    const fn = slice(mod, 'Function("ringInApp")', 'Function("soundState")');
    assert.match(fn, /RingPlan\.of\(context, Notifier\.callChannel\(context\), Notifier\.callerUri\(context, callerId\), inApp = true\)/);
    assert.match(fn, /CallRinger\.ringInApp\(context, callId, plan\)/);
    const inApp = slice(ringer, 'fun ringInApp(', 'fun silence(');
    assert.match(inApp, /appRinging\(true\)/);
    assert.match(inApp, /Bell\.start\(ctx, p\)/);
    // Bell: MediaPlayer looping + ringtone vibration attributes (USAGE_RINGTONE on 33+)
    assert.match(ringer, /p\.isLooping = true/);
    assert.match(ringer, /VibrationAttributes\.createForUsage\(VibrationAttributes\.USAGE_RINGTONE\)/);
    assert.match(js, /if \(ringing && nativeNotify\.ringInApp\(ringing\.callId, ringing\.callerId\)\) return;/);
  });

  it('the older in-app ring loops with MediaPlayer (Ringtone.isLooping is Android 9+) and pauses CallRinger even for "none"', () => {
    const fn = slice(mod, 'Function("playTone")', 'Function("vibrate")');
    assert.ok(fn.indexOf('CallRinger.appRinging(true)') < fn.indexOf('toUri(uri, ringtone) ?: return@Function'));
    assert.match(fn, /looping = Bell\.loop\(context, u\)/);
  });

  it('stopTone cancels only the module\'s own vibration, never CallRinger\'s', () => {
    const stop = slice(mod, 'private fun stopAppRing()', 'private fun applySecure(');
    assert.match(stop, /buzzing\?\.cancel\(\)/);
    assert.doesNotMatch(mod, /getSystemService\(Vibrator::class\.java\)\?\.cancel\(\)/);
    // stopping the in-app ring stops the Bell only when the app owned it
    const app = slice(ringer, 'fun appRinging(', 'fun ringInApp(');
    assert.match(app, /if \(on \|\| was\) Bell\.stop\(\)/);
  });
});

describe('app swiped away / JS gone mid-ring: later calls ring again', () => {
  it('OnDestroy stops the in-app ring and resets appRings; appRings needs a live JS instance', () => {
    const destroy = mod.slice(mod.indexOf('OnDestroy {'));
    assert.match(destroy, /stopAppRing\(\)/);
    assert.match(read(`${NATIVE}PingUpNotifyModule.kt`).slice(mod.indexOf('private fun stopAppRing()')), /CallRinger\.appRinging\(false\)/);
    assert.match(ringer, /val appRings: Boolean get\(\) = appRingsOn && CallEvents\.jsAlive/);
    // a call that ended with JS no longer counts as "in a Vaanio call"
    assert.match(destroy, /if \(CallAudio\.inCall\) try \{ appContext\.reactContext\?\.let \{ CallAudio\.set\(it, "off"\) \} \}/);
  });
});

describe('Home / lock while the open app rings: the native ringer takes over', () => {
  it('a push during the in-app ring is held by CallRinger, and resume rings it when the app leaves', () => {
    assert.match(ringer, /internal fun hold\(ctx: Context, callId: String, p: RingPlan, timeoutMs: Long\)/);
    assert.match(showCall, /if \(!plan\.rings \|\| !CallRinger\.start\(ctx, callId, q, plan, ring\)\) CallRinger\.hold\(ctx, callId, plan, ring\)/);
    const resume = slice(ringer, 'fun resume(', '\n    }');
    assert.match(resume, /wanted && ringingId == callId && mayRing\(callId\) && !Bell\.playing/);
    const move = slice(js, 'function moveRinging(', 'export function startRinging(');
    assert.ok(move.indexOf('stopRinging()') < move.indexOf('nativeNotify.showCall(c, left)'), 'the app stops first, then hands over');
    // cancel, not callOver: callOver would block the native ring when leaving the app again
    assert.match(move, /nativeNotify\.cancelCall\(ringing\.callId\)/);
    assert.match(notifier, /if \(!call\.optBoolean\("again"\) && \(wasMissed\(ctx, callId\) \|\| isOver\(ctx, callId\)\)\) return false/);
  });
});

describe('conversation tones', () => {
  const ok: SoundState = { ringerMode: 'normal', filter: 'all', audioMode: AUDIO_MODE.NORMAL, inCall: false, ringing: false };

  it('play only on a normal ringer, DND off, and with no call or ring going on', () => {
    assert.equal(toneAllowed(ok), true);
    assert.equal(toneAllowed({ ...ok, filter: 'unknown' }), true);
    assert.equal(toneAllowed({ ...ok, ringerMode: 'silent' }), false);
    assert.equal(toneAllowed({ ...ok, ringerMode: 'vibrate' }), false);
    for (const f of ['priority', 'alarms', 'none'] as const) assert.equal(toneAllowed({ ...ok, filter: f }), false, f);
    assert.equal(toneAllowed({ ...ok, inCall: true }), false);
    assert.equal(toneAllowed({ ...ok, ringing: true }), false);
    for (const m of [AUDIO_MODE.RINGTONE, AUDIO_MODE.IN_CALL, AUDIO_MODE.IN_COMMUNICATION, AUDIO_MODE.CALL_SCREENING]) assert.equal(toneAllowed({ ...ok, audioMode: m }), false, String(m));
  });

  it('both tones (in and out) check the native sound state first', () => {
    const play = slice(js, 'function play(', '/** a message I sent went out */');
    assert.match(play, /const state = nativeNotify\.soundState\(\);\s*if \(state && !toneAllowed\(state\)\) return;/);
    const state = slice(mod, 'Function("soundState")', 'Function("setCallerNumbers")');
    for (const k of ['ringerMode', 'filter', 'audioMode', 'inCall', 'ringing']) assert.ok(state.includes(`"${k}" to`), k);
    assert.match(state, /CallAudio\.inCall/);
  });
});

describe('ring deadline: the server\'s ringUntil / ru, else 30 s', () => {
  it('cuts the ring to the deadline and never rings past it', () => {
    assert.equal(DEFAULT_RING_MS, 30_000);
    assert.equal(ringWindowMs(30_000, undefined, 1_000), 30_000);
    assert.equal(ringWindowMs(0, undefined, 1_000), 30_000);
    assert.equal(ringWindowMs(30_000, 11_000, 1_000), 10_000);
    assert.equal(ringWindowMs(30_000, 100_000, 1_000), 30_000);
    assert.equal(ringWindowMs(30_000, 1_000, 1_000), 0);
    assert.equal(ringWindowMs(30_000, 500, 1_000), 0);
    assert.equal(parseRingUntil('1700000000000'), 1_700_000_000_000);
    assert.equal(parseRingUntil(1_700_000_000_000), 1_700_000_000_000);
    for (const bad of ['', 'x', -5, 0, null, undefined, {}]) assert.equal(parseRingUntil(bad), undefined, String(bad));
  });

  it('remembers ringUntil per call from the live connection', () => {
    const now = Date.now();
    noteRingUntil('c-deadline', String(now + 12_000));
    assert.ok(Math.abs(ringLeftMs('c-deadline', now) - 12_000) < 5);
    noteRingUntil('c-over', now - 1);
    assert.equal(ringLeftMs('c-over', now), 0);
    assert.equal(ringLeftMs('c-unknown', now), 30_000);
  });

  it('a phone clock that is wrong still rings the full time (server sentAt / sa)', () => {
    const server = 1_700_000_000_000;
    // phone 60 s fast: the deadline moves onto the phone's clock, so it still rings 30 s
    const fast = server + 60_000;
    noteRingUntil('c-fast', server + 30_000, server, fast);
    assert.equal(ringLeftMs('c-fast', fast), 30_000);
    // phone 60 s slow: never rings past the server's deadline either
    const slow = server - 60_000;
    noteRingUntil('c-slow', String(server + 20_000), String(server), slow);
    assert.equal(ringLeftMs('c-slow', slow), 20_000);
    // an older server without sentAt: the deadline as sent
    assert.equal(localRingUntil(server, undefined, fast), server);
    assert.equal(localRingUntil(undefined, server, fast), undefined);
  });

  it('native mirrors it (RingTime), the push reads ru, and nothing says 35 s any more', () => {
    const w = slice(ringer, 'fun window(', '\n  }');
    assert.match(w, /if \(left <= 0\) 0 else minOf\(base, left\)/);
    assert.match(ringer, /const val DEFAULT_MS = 30_000L/);
    const svc = read(`${NATIVE}PingUpMessagingService.kt`);
    assert.match(svc, /RingTime\.local\(d\["ru"\]\?\.toLongOrNull\(\), d\["sa"\]\?\.toLongOrNull\(\), now\)/);
    assert.match(svc, /RingTime\.window\(Notifier\.settings\(ctx\)\.optLong\("ringMs", RingTime\.DEFAULT_MS\), until, now\)/);
    assert.match(slice(ringer, 'fun local(', '\n}'), /now \+ \(ringUntil - sentAt\)/);
    for (const branch of ['"call" -> {', '"group_call" -> {']) assert.match(slice(svc, branch, '\n      }'), /if \(ring <= 0\) return/, branch);
    assert.doesNotMatch(svc, /45_000/);
    assert.match(showCall, /timeoutMs\.coerceIn\(1_000, 120_000\)/);
    const settings = read('src/lib/notifySettings.ts');
    assert.match(settings, /const RING_MS = DEFAULT_RING_MS;/);
    assert.doesNotMatch(settings + js, /35_000/);
    assert.match(js, /const left = ringLeftMs\(c\.callId\);\s*\/\/[^\n]*\n\s*if \(left <= 0\) return;/);
    assert.match(read('src/store/live.ts'), /noteRingUntil\(p\.callId, p\.ringUntil, p\.sentAt\)/);
    assert.match(read('src/lib/groupCall.ts'), /noteRingUntil\(roomId!, d\.ringUntil, d\.sentAt\)/);
  });
});

describe('call-notification taps: no stale Answer replays', () => {
  const now = 10_000_000;
  it('drops taps from Recents, too old, from the future, or seen already; a group call asked again is new', () => {
    const fresh = { callId: 'c1', at: now - 5_000, now, fromHistory: false, seen: {} };
    assert.equal(callActionStale(fresh), false);
    assert.equal(callActionStale({ ...fresh, fromHistory: true }), true);
    assert.equal(callActionStale({ ...fresh, callId: '' }), true);
    assert.equal(callActionStale({ ...fresh, at: now - CALL_ACTION_MAX_AGE_MS - 1 }), true);
    assert.equal(callActionStale({ ...fresh, at: now + 120_000 }), true);
    assert.equal(callActionStale({ ...fresh, at: 0 }), false, 'older intents without a time still count once');
    const seen = { [callActionKey('c1', fresh.at)]: now - 1_000 };
    assert.equal(callActionStale({ ...fresh, seen }), true);
    assert.equal(callActionStale({ ...fresh, seen: { [callActionKey('c1', fresh.at)]: now - CALL_ACTION_SEEN_TTL_MS } }), false);
    assert.equal(callActionStale({ ...fresh, at: now - 1_000, seen }), false, 'same room, new notification');
    assert.equal(callActionKey('c1', 0), 'c1');
  });

  it('native: claimed once (prefs), never cancels another call, the Package ignores old taps too', () => {
    const guard = notifier.slice(notifier.indexOf('internal object CallActionGuard'));
    assert.match(guard, /const val MAX_AGE_MS = 3 \* 60_000L/);
    assert.match(guard, /const val SEEN_TTL_MS = 30 \* 60_000L/);
    assert.match(guard, /if \(fromHistory \|\| callId\.isEmpty\(\)\) return true/);
    assert.match(guard, /if \(at > 0 && \(now - at > MAX_AGE_MS \|\| at - now > 60_000\)\) return true/);
    assert.match(notifier, /\.putExtra\(EXTRA_AT, System\.currentTimeMillis\(\)\)/);
    assert.match(notifier, /FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY/);
    const take = slice(mod, 'private fun takeCallAction(', 'private fun stopSound()');
    assert.match(take, /if \(!Notifier\.claimCallAction\(context, intent, callId\)\) return null/);
    assert.match(take, /Notifier\.cancelCall\(context, callId\)/);
    assert.doesNotMatch(take, /cancelCall\(context, null\)/);
    assert.ok(take.indexOf('claimCallAction') < take.indexOf('CallWindow.open'));
    const pkg = read(`${NATIVE}PingUpNotifyPackage.kt`);
    assert.match(pkg, /System\.currentTimeMillis\(\) - at <= CallActionGuard\.MAX_AGE_MS/);
    // the cold-start path reads the same guarded action
    assert.match(js, /handleCallAction\(nativeNotify\.consumeCallAction\(\)\)/);
  });
});

describe('Answer from the notification or a headset', () => {
  it('Answer stops the ring at once in the Package (before JS boots)', () => {
    const pkg = read(`${NATIVE}PingUpNotifyPackage.kt`);
    assert.match(pkg, /if \(answer\) callId\(i\)\?\.let \{ Notifier\.callOver\(a, it, closeScreen = false\) \}/);
  });

  it('Telecom answer with Vaanio closed: the incoming screen opens it, else a "Tap to join" alert and a BAL send', () => {
    const tel = read(`${NATIVE}CallTelecom.kt`);
    const fn = slice(tel, 'private fun answerFromNotification(', 'private fun declineFromNotification(');
    assert.match(fn, /if \(!IncomingCallActivity\.answerFromSystem\(id\)\) Notifier\.openToAnswer\(ctx, call\)/);
    assert.doesNotMatch(fn, /ctx\.startActivity/);
    const open = slice(notifier, 'fun openToAnswer(', 'private fun showJoin(');
    assert.match(open, /if \(!appInForeground\(ctx\)\) showJoin\(ctx, call, pi\)/);
    assert.match(open, /setPendingIntentBackgroundActivityStartMode/);
    const join = slice(notifier, 'private fun showJoin(', 'fun silenceCall(');
    assert.match(join, /R\.string\.pingup_call_tap_to_join/);
    assert.match(join, /setFullScreenIntent\(open, true\)/);
    // it goes with the call
    assert.match(slice(notifier, 'fun cancelCall(', 'fun callOver('), /nm\.cancel\(JOIN_TAG, CALL_ID\)/);
    const act = read(`${NATIVE}IncomingCallActivity.kt`);
    assert.match(act, /fun answerFromSystem\(callId: String\): Boolean/);
    assert.match(act, /main\.post \{ a\.answer\(\) \}/);
  });

  it('"Tap to join the call" in all 10 languages', () => {
    for (const l of LOCALES) {
      const xml = read(`${MOD}res/values${l === 'en' ? '' : `-${l}`}/pingup_ringer.xml`);
      const m = xml.match(/<string name="pingup_call_tap_to_join">([^<]+)<\/string>/);
      assert.ok(m, l);
      if (l !== 'en') assert.notEqual(m![1], 'Tap to join the call', `${l} is translated`);
    }
  });
});

describe('call waiting rings once', () => {
  it('during my Vaanio call: nothing native when the app is in front, a quiet heads-up otherwise', () => {
    assert.equal(waitingAlert({ pingUpInCall: false, appForeground: true }), 'ring');
    assert.equal(waitingAlert({ pingUpInCall: true, appForeground: true }), 'none');
    assert.equal(waitingAlert({ pingUpInCall: true, appForeground: false }), 'quiet');
    const w = slice(notifier, 'fun waitingAlert(', '\n  }');
    assert.match(w, /!pingUpInCall -> "ring"/);
    assert.match(w, /appForeground -> "none"/);
    assert.match(showCall, /if \(waiting == "none"\) return false/);
    // no insistent flag, no full-screen screen over the ongoing call; plain actions (CallStyle needs one of them)
    assert.match(showCall, /if \(waiting == "quiet"\) \{[\s\S]*?n = build\(quiet \?: loud, fullScreen = false\)/);
    assert.match(showCall, /if \(fullScreen\) b\.setFullScreenIntent\(screen, true\)/);
    assert.ok(showCall.indexOf('if (waiting == "none") return false') < showCall.indexOf('putString("ringing", callId)'));
  });
});

describe('volume key silences the ring (like WhatsApp)', () => {
  it('on the lock-screen call screen, and natively while ringing (a ring-volume change)', () => {
    const act = read(`${NATIVE}IncomingCallActivity.kt`);
    assert.match(act, /KEYCODE_VOLUME_UP \|\| keyCode == KeyEvent\.KEYCODE_VOLUME_DOWN \|\| keyCode == KeyEvent\.KEYCODE_VOLUME_MUTE/);
    assert.match(act, /CallRinger\.silence\(\)\s*return true/);
    assert.match(ringer, /if \(ok\) VolumeWatch\.watch\(app\) \{ CallRinger\.silence\(\) \}/);
    assert.match(ringer, /registerContentObserver\(Settings\.System\.CONTENT_URI, true, o\)/);
    assert.match(slice(ringer, 'fun stop() {', 'private fun play('), /VolumeWatch\.unwatch\(\)/);
    // silenced stays silenced: resume, the service and the in-app ring check it
    assert.match(ringer, /private fun mayRing\(callId: String\) = !appRings && silencedId != callId/);
    assert.match(slice(ringer, 'fun ringInApp(', 'fun silence('), /if \(silencedId != callId\) Bell\.start/);
  });
});

describe('silenced callers never see "Ringing"', () => {
  it('live.ts sends call:ringing only after the silence check', () => {
    const live = read('src/store/live.ts');
    const h = slice(live, "listen('call:incoming'", "listen('call:ringing'");
    assert.ok(h.indexOf('silenceIncoming(') > 0);
    assert.ok(h.indexOf('silenceIncoming(') < h.indexOf("emitWithAck('call:ringing'"));
  });
});

describe('CallRinger never crashes the app', () => {
  it('a failed typed startForeground still calls startForeground before stopping', () => {
    const start = slice(ringer, 'override fun onStartCommand', 'internal fun foreground');
    const fail = start.slice(0, start.indexOf('running = this'));
    assert.ok(fail.indexOf('startForeground(Notifier.CALL_ID, placeholder())') < fail.indexOf('stopSelf()'));
  });
});
