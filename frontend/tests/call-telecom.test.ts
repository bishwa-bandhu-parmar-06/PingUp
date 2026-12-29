/// <reference types="node" />
/** Another app's call (phone, WhatsApp) holds a Vaanio call instead of cutting it: Android Telecom (core-telecom)
 *  and the audio-focus fallback, their pure cores, strings and the native wiring. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { focusStep, HOLD_AFTER_MS, initialFocus, ringEnded, type FocusCtx, type FocusInput, type FocusMachine } from '@/lib/callFocusCore';
import { createInflight, telecomAction, telecomMessage, telecomTarget, type AppSnapshot, type TelecomInput } from '@/lib/callTelecomCore';
import { setLocale, translate } from '@/i18n/core';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const MOD = 'modules/pingup-notify/android/';
const NATIVE = `${MOD}src/main/java/app/pingup/notify/`;
const LOCALES = ['en', 'hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'ml', 'pa'] as const;

const live: FocusCtx = { connected: true, held: false, telecom: false, ringing: false };
const loss: FocusInput = { type: 'focus', focus: 'transient', mode: 'in_call' };
const gain: FocusInput = { type: 'focus', focus: 'gain', mode: 'normal' };

/** runs inputs at the given times; returns every action and the last state */
function play(steps: [number, FocusInput, Partial<FocusCtx>?][], start: FocusMachine = initialFocus) {
  let m = start;
  const actions: string[] = [];
  let wake: number | null = null;
  for (const [at, input, ctx] of steps) {
    const r = focusStep(m, { ...live, ...ctx }, input, at);
    m = r.next;
    wake = r.wakeAt;
    if (r.action) actions.push(r.action);
  }
  return { m, actions, wake };
}

describe('audio-focus fallback (callFocusCore)', () => {
  it('a loss holds the call only once it lasted HOLD_AFTER_MS', () => {
    const early = play([[0, loss], [HOLD_AFTER_MS - 1, { type: 'tick' }]]);
    assert.deepEqual(early.actions, []);
    assert.equal(early.wake, HOLD_AFTER_MS);
    const late = play([[0, loss], [HOLD_AFTER_MS, { type: 'tick' }]]);
    assert.deepEqual(late.actions, ['hold']);
    assert.ok(late.m.autoHeld);
  });

  it('a short loss (notification chime) never holds', () => {
    const r = play([[0, loss], [400, gain], [5_000, { type: 'tick' }]]);
    assert.deepEqual(r.actions, []);
  });

  it('ducking is ignored', () => {
    const r = play([[0, { type: 'focus', focus: 'duck', mode: 'normal' }], [10_000, { type: 'tick' }]]);
    assert.deepEqual(r.actions, []);
    assert.equal(r.m.lost, false);
  });

  it('gain resumes only a call it held itself', () => {
    const auto = play([[0, loss], [2_000, { type: 'tick' }], [2_100, { type: 'tick' }, { held: true }], [9_000, gain, { held: true }]]);
    assert.deepEqual(auto.actions, ['hold', 'resume']);
    assert.equal(auto.m.autoHeld, false);
    // held by hand before the other call: stays held when the focus comes back
    const manual = play([[0, loss, { held: true }], [5_000, { type: 'tick' }, { held: true }], [9_000, gain, { held: true }]]);
    assert.deepEqual(manual.actions, []);
  });

  it('resumed by hand meanwhile: the focus coming back does nothing more', () => {
    const r = play([[0, loss], [2_000, { type: 'tick' }], [2_500, { type: 'tick' }, { held: true }], [3_000, { type: 'tick' }, { held: false }], [9_000, gain]]);
    assert.deepEqual(r.actions, ['hold']);
  });

  it('never while Telecom runs the call (it asks for hold itself), and no double hold', () => {
    const r = play([[0, loss, { telecom: true }], [10_000, { type: 'tick' }, { telecom: true }]]);
    assert.deepEqual(r.actions, []);
    const t = play([[0, loss, { telecom: true }], [100, { type: 'telecomHold' }, { telecom: true }], [100 + HOLD_AFTER_MS, { type: 'tick' }, { telecom: true }], [200 + HOLD_AFTER_MS, { type: 'telecomHold' }, { telecom: true, held: true }], [10_000, { type: 'tick' }, { telecom: true, held: true }]]);
    assert.deepEqual(t.actions, ['hold']);
    // the other call ended: the focus / normal mode comes back → resumed
    const back = play([[11_000, gain, { telecom: true, held: true }]], t.m);
    assert.deepEqual(back.actions, ['resume']);
  });

  it('Telecom taking the call away for a moment (Samsung, as a call starts) never holds it', () => {
    const r = play([[0, { type: 'telecomHold' }, { telecom: true }], [2, { type: 'telecomResume' }, { telecom: true }], [5_000, { type: 'tick' }, { telecom: true }]]);
    assert.deepEqual(r.actions, []);
    assert.equal(r.m.autoHeld, false);
  });

  it('a loss left from the last call never holds the next one as it connects', () => {
    // call A: Telecom took the focus and never gave it back; call A ends; call B joins before its Telecom session
    const r = play([[0, loss], [1_000, { type: 'tick' }, { inCall: false, connected: false }], [60_000, { type: 'tick' }]]);
    assert.deepEqual(r.actions, []);
    assert.equal(r.m.lost, false);
  });

  it('a loss while Telecom runs the call is Telecom\'s own, also once Telecom is gone', () => {
    assert.deepEqual(play([[0, loss, { telecom: true }], [5_000, { type: 'tick' }]]).actions, []);
    // lost just before the session was known, then Telecom had it
    assert.deepEqual(play([[0, loss], [300, { type: 'tick' }, { telecom: true }], [5_000, { type: 'tick' }]]).actions, []);
  });

  it('no hold while the call still rings or connects, or while Vaanio itself rings', () => {
    assert.deepEqual(play([[0, loss, { connected: false }], [10_000, { type: 'tick' }, { connected: false }]]).actions, []);
    assert.deepEqual(play([[0, loss, { ringing: true }], [10_000, { type: 'tick' }, { ringing: true }]]).actions, []);
    // a phone ringing (ringtone mode) isn't a call yet
    assert.deepEqual(play([[0, { type: 'focus', focus: 'transient', mode: 'ringtone' }], [10_000, { type: 'tick' }]]).actions, []);
    // ...answered: in-call mode → held after the wait
    const answered = play([[0, { type: 'focus', focus: 'transient', mode: 'ringtone' }], [5_000, { type: 'focus', focus: 'transient', mode: 'in_call' }]]);
    assert.deepEqual(answered.actions, ['hold']);
  });

  it('Vaanio’s own ring ending starts the wait again', () => {
    const r = play([[0, loss, { ringing: true }]]);
    const m = ringEnded(r.m, 8_000);
    assert.deepEqual(play([[8_500, { type: 'tick' }]], m).actions, []);
    assert.deepEqual(play([[8_000 + HOLD_AFTER_MS, { type: 'tick' }]], m).actions, ['hold']);
  });

  it('a failed hold is tried again after another full wait', () => {
    const r = play([[0, loss], [2_000, { type: 'tick' }], [2_100, { type: 'holdFailed' }], [2_200, { type: 'tick' }]]);
    assert.deepEqual(r.actions, ['hold']);
    assert.deepEqual(play([[2_100 + HOLD_AFTER_MS, { type: 'tick' }]], r.m).actions, ['hold']);
  });

  it('the call ending forgets the hold', () => {
    const r = play([[0, loss], [2_000, { type: 'tick' }], [3_000, { type: 'tick' }, { connected: false }]]);
    assert.equal(r.m.autoHeld, false);
  });
});

const one = (over: Partial<NonNullable<TelecomInput['active']>> = {}): TelecomInput => ({
  incoming: null, held: null, room: null,
  active: { callId: 'c1', name: 'Asha', video: false, connected: true, heldByMe: false, ...over },
});

describe('Telecom target (callTelecomCore)', () => {
  it('ringing → answered → held → resumed, one session key', () => {
    const ring = telecomTarget({ incoming: { callId: 'c1', name: 'Asha', video: true }, active: null, held: null, room: null }, null)!;
    assert.deepEqual(ring, { key: 'c1', name: 'Asha', video: true, incoming: true, state: 'ringing' });
    const up = telecomTarget(one({ video: true }), ring)!;
    assert.equal(up.state, 'active');
    assert.equal(up.incoming, true);
    assert.equal(telecomTarget(one({ heldByMe: true }), up)!.state, 'held');
    assert.equal(telecomTarget(one(), up)!.key, 'c1');
  });

  it('an outgoing call dials until connected; a video upgrade is passed on', () => {
    const dial = telecomTarget(one({ connected: false }), null)!;
    assert.deepEqual([dial.state, dial.incoming], ['dialing', false]);
    const up = telecomTarget(one(), dial)!;
    assert.equal(up.state, 'active');
    assert.equal(telecomTarget(one({ video: true }), up)!.video, true);
  });

  it('call waiting keeps the session (Vaanio-to-Vaanio swaps stay one Telecom call)', () => {
    const up = telecomTarget(one(), null)!;
    const swapped = telecomTarget({ incoming: null, room: null, held: { callId: 'c1' }, active: { callId: 'c2', name: 'Ravi', video: false, connected: true, heldByMe: false } }, up)!;
    assert.deepEqual([swapped.key, swapped.state], ['c1', 'active']);
    // a new call placed while the first is held isn't "dialing" again
    const placing = telecomTarget({ incoming: null, room: null, held: { callId: 'c1' }, active: { callId: 'c3', name: 'X', video: false, connected: false, heldByMe: false } }, up)!;
    assert.equal(placing.state, 'active');
    // only the held call left
    assert.equal(telecomTarget({ incoming: null, room: null, active: null, held: { callId: 'c1' } }, up)!.state, 'held');
  });

  it('a group call room, held locally or on the server', () => {
    const room = { roomId: 'r1', name: 'Group voice call', video: false, waiting: false, heldByMe: false };
    const up = telecomTarget({ incoming: null, active: null, held: null, room }, null)!;
    assert.deepEqual([up.key, up.state], ['r1', 'active']);
    assert.equal(telecomTarget({ incoming: null, active: null, held: null, room: { ...room, heldByMe: true } }, up)!.state, 'held');
  });

  it('ringing during a Vaanio call is no second Telecom call', () => {
    const up = telecomTarget(one(), null)!;
    const t = telecomTarget({ ...one(), incoming: { callId: 'c9', name: 'Z', video: false } }, up)!;
    assert.equal(t.key, 'c1');
  });

  it('messages to native: only changes, then "none" for the ended session', () => {
    const up = telecomTarget(one(), null)!;
    assert.equal(telecomMessage(null, up), JSON.stringify(up));
    assert.equal(telecomMessage(up, { ...up }), null);
    assert.deepEqual(JSON.parse(telecomMessage(up, null)!), { key: 'c1', state: 'none' });
    assert.equal(telecomMessage(null, null), null);
  });
});

describe('Telecom requests → existing Vaanio actions', () => {
  const snap = (s: Partial<AppSnapshot>): AppSnapshot => ({ incoming: null, active: null, room: null, ...s });
  const active = { callId: 'c1', connected: true, heldByMe: false };

  it('hold → the existing hold, once; already held → nothing', () => {
    assert.equal(telecomAction('hold', snap({ active }), 'c1'), 'hold');
    assert.equal(telecomAction('hold', snap({ active: { ...active, heldByMe: true } }), 'c1'), null);
    assert.equal(telecomAction('hold', snap({ active: { ...active, connected: false } }), 'c1'), 'hangup');
    assert.equal(telecomAction('hold', snap({ room: { roomId: 'r1', heldByMe: false } }), 'r1'), 'holdGroup');
  });

  it('resume, end (hang up / leave / decline), answer', () => {
    assert.equal(telecomAction('resume', snap({ active: { ...active, heldByMe: true } }), 'c1'), 'resume');
    assert.equal(telecomAction('resume', snap({ active }), 'c1'), null);
    assert.equal(telecomAction('resume', snap({ room: { roomId: 'r1', heldByMe: true } }), 'r1'), 'resumeGroup');
    assert.equal(telecomAction('end', snap({ active }), 'c1'), 'hangup');
    assert.equal(telecomAction('end', snap({ room: { roomId: 'r1', heldByMe: false } }), 'r1'), 'leaveGroup');
    assert.equal(telecomAction('end', snap({ incoming: { callId: 'c5' } }), 'c5'), 'decline');
    assert.equal(telecomAction('end', snap({}), 'c5'), null);
    assert.equal(telecomAction('answer', snap({ incoming: { callId: 'c5' } }), 'c5'), 'answer');
    assert.equal(telecomAction('answer', snap({ incoming: { callId: 'c5' }, active }), 'c5'), null);
    assert.equal(telecomAction('answer', snap({ incoming: { callId: 'c6' } }), 'c5'), null);
  });

  it('a repeated request while the action runs is dropped (idempotent)', async () => {
    const inflight = createInflight();
    let calls = 0;
    let release!: () => void;
    const slow = () => new Promise<void>((r) => { calls++; release = r; });
    const first = inflight.run('hold', slow);
    assert.equal(await inflight.run('hold', slow), false);
    release();
    assert.equal(await first, true);
    assert.equal(calls, 1);
    assert.equal(await inflight.run('hold', async () => { calls++; }), true);
    assert.equal(calls, 2);
  });
});

describe('strings', () => {
  it('JS strings in every app language', () => {
    const keys = ['callTelecom.holdsOtherCall', 'callTelecom.onHoldOtherCall'];
    setLocale('en');
    const en = keys.map((k) => translate(k));
    for (const l of LOCALES) {
      setLocale(l);
      keys.forEach((k, i) => {
        const s = translate(k);
        assert.ok(s && s !== k.split('.')[1], `${k} in ${l}`);
        if (l !== 'en') assert.notEqual(s, en[i], `${k} translated in ${l}`);
      });
    }
    setLocale('en');
  });

  it('native string in all 10 locales', () => {
    for (const l of LOCALES) {
      const xml = read(`${MOD}src/main/res/values${l === 'en' ? '' : `-${l}`}/pingup_telecom.xml`);
      assert.match(xml, /<string name="pingup_telecom_holds_other">[^<]+<\/string>/, l);
      if (l !== 'en') assert.ok(!xml.includes('Answering will'), `${l} translated`);
    }
  });
});

describe('manifest, permissions and native wiring', () => {
  const manifest = read(`${MOD}src/main/AndroidManifest.xml`);
  const plugin = read('plugins/withPingUpCalls.js');
  const app = JSON.parse(read('app.json')).expo.android as { permissions?: string[] };

  it('MANAGE_OWN_CALLS (normal permission) and the phoneCall service type', () => {
    assert.match(manifest, /android\.permission\.MANAGE_OWN_CALLS/);
    assert.match(plugin, /'android:foregroundServiceType': 'phoneCall\|microphone\|camera'/);
    assert.match(plugin, /FOREGROUND_SERVICE_PHONE_CALL/);
  });

  it('no phone-state, overlay or battery-exemption permission', () => {
    const all = manifest + plugin + JSON.stringify(app.permissions ?? []);
    for (const bad of ['READ_PHONE_STATE', 'SYSTEM_ALERT_WINDOW', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS']) assert.ok(!all.includes(bad), bad);
  });

  it('core-telecom is a dependency of the module', () => {
    assert.match(read(`${MOD}build.gradle`), /implementation 'androidx\.core:core-telecom:1\.\d+\.\d+'/);
  });

  it('Telecom is optional: every entry point falls back, Android 9+ only', () => {
    const tel = read(`${NATIVE}CallTelecom.kt`);
    assert.match(tel, /MIN_SDK = 28/);
    assert.match(tel, /registerAppWithTelecom[\s\S]*?catch \(e: Throwable\)[\s\S]*?broken = true/);
    assert.match(tel, /m\.addCall\([\s\S]*?catch \(e: Throwable\)/);
    for (const fn of ['fun update(', 'fun ringing(', 'private suspend fun run(']) {
      const body = tel.slice(tel.indexOf(fn), tel.indexOf(fn) + 1800);
      assert.match(body, /catch \(e: Throwable\)/, fn);
    }
    // a failed add never hangs up the Vaanio call
    const fin = tel.slice(tel.indexOf('private fun finished('), tel.indexOf('private fun finished(') + 500);
    assert.ok(!fin.includes('onTelecom'), 'finished() emits nothing');
    // the service still starts if the phoneCall type is refused
    const svc = read(`${NATIVE}PingUpCallService.kt`);
    assert.match(svc, /t or phoneCall\(\)[\s\S]*?catch \(e: Exception\)[\s\S]*?startForeground\(this, NOTIFICATION_ID, n, t\)/);
  });

  it('audio routes through Telecom endpoints when Telecom runs the call; AudioManager otherwise', () => {
    const audio = read(`${NATIVE}CallAudio.kt`);
    assert.match(audio, /if \(CallTelecom\.route\(route\)\) return/);
    const tel = read(`${NATIVE}CallTelecom.kt`);
    assert.match(tel, /requestEndpointChange/);
    assert.match(tel, /availableEndpoints\.collect/);
  });

  it('audio focus: voice-communication gain, abandoned at call end', () => {
    const focus = read(`${NATIVE}CallFocus.kt`);
    assert.match(focus, /AudioFocusRequest\.Builder\(AudioManager\.AUDIOFOCUS_GAIN\)/);
    assert.match(focus, /USAGE_VOICE_COMMUNICATION/);
    assert.match(focus, /abandonAudioFocusRequest/);
    assert.match(read(`${NATIVE}CallAudio.kt`), /CallFocus\.stop\(\)/);
  });

  it('bridged to JavaScript and mounted once', () => {
    const mod = read(`${NATIVE}PingUpNotifyModule.kt`);
    for (const s of ['"onTelecom"', '"onCallFocus"', 'Function("telecomUpdate")', 'Function("setCallFocusHeld")', 'CallTelecom.jsGone()']) assert.ok(mod.includes(s), s);
    assert.match(read('src/app/_layout.tsx'), /<CallTelecomHost \/>/);
    // the store stays free of native modules
    assert.ok(!read('src/store/live.ts').includes('callTelecom'));
  });
});

describe('group hold for another app’s call is seen by the room', () => {
  const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  it('asks the server for an external hold first, and keeps the local mute only as the fallback', () => {
    const host = src('src/components/CallTelecomHost.tsx');
    assert.match(host, /groupCall\.hold\(true, true\)/);
    assert.match(host, /groupCall\.externalHold\) \{ ok = \(await groupCall\.hold\(false, true\)\)/);
  });
  it('the room doesn’t bring me back by itself while the other app’s call is on', () => {
    assert.match(src('src/components/GroupCallHost.tsx'), /groupCall\.held && !groupCall\.externalHold && shouldResumeGroup/);
    assert.match(src('src/lib/groupCall.ts'), /external \? \{ external: true \} : \{\}/);
  });
});

describe('phone call hold UI', () => {
it('after a phone call ends the Vaanio call stays on hold with a Resume card (no auto-resume)', () => {
  const host = fs.readFileSync('src/components/CallTelecomHost.tsx', 'utf8');
  assert.match(host, /if \(r\.action === 'resume' && i\.type === 'telecomResume'\) setAskResume\(/);
  assert.match(host, /onPress=\{\(\) => \{ setAskResume\(null\); void perform\('resume'\); \}\}/);
  assert.match(host, /t\('callTelecom\.otherCallEnded'\)/);
});

it('minimised video call: a draggable floating window with full-screen and close buttons', () => {
  const w = fs.readFileSync('src/components/CallMiniWindow.tsx', 'utf8');
  assert.match(w, /onPress=\{\(\) => setHiddenFor\(key\)\}/);
  assert.match(w, /if \(!call \|\| pathname\.startsWith\('\/call'\) \|\| inPip \|\| hiddenFor === key\) return null;/);
  assert.match(fs.readFileSync('src/app/_layout.tsx', 'utf8'), /<CallMiniWindow \/>/);
  const g = fs.readFileSync('src/app/call/group.tsx', 'utf8');
  assert.match(g, /\{full \? null : <IconButton color=\{colors\.text\} icon=\{UserPlus\}/);
});
});

describe('calling someone already on a call', () => {
  it('the server says so and the caller sees "On another call · Ringing…"', () => {
    const svc = fs.readFileSync('../backend/src/services/call.service.ts', 'utf8');
    assert.match(svc, /return \{ callId: call\.id, chatId, \.\.\.\(call\.waiting \? \{ waiting: true \} : \{\}\) \};/);
    const live = fs.readFileSync('src/store/live.ts', 'utf8');
    assert.match(live, /\.\.\.\(ack\.data\.waiting \? \{ peerOnCall: true \} : \{\}\)/);
    const s = fs.readFileSync('src/lib/useCallSession.ts', 'utf8');
    assert.match(s, /existing\?\.peerOnCall \? t\('callScreen\.peerOnCall'\)/);
  });
});
