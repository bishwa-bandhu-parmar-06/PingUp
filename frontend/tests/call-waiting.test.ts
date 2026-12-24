import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveCall, IncomingCall } from '../src/data/types';
import { initialState, reducer, type AppState } from '../src/store/reducer';
import { waitingChoice } from '../src/lib/callWaiting';
import { isHeld, shouldResumeGroup, trackOn } from '../src/lib/groupHoldCore';
import { createCallPair } from '../src/lib/rtc/callPair';
import type { createCallEngine } from '../src/lib/rtc/engine';
import { pipWanted } from '../src/lib/pipCore';
import { applyCaption, captionProblem, captionsActive, emptyCaptions, liveWanters, localProblem, parseCaption, shouldTranscribe, visibleCaption, WANT_TTL_MS } from '../src/lib/captionsCore';

const call = (callId: string, personId: string, over: Partial<ActiveCall> = {}): ActiveCall =>
  ({ callId, personId, media: 'voice', startedAt: 1, phase: 'connected', ...over });
const inc = (callId: string, personId = 'z'): IncomingCall => ({ callId, personId, chatId: 'c', media: 'voice' });

describe('call waiting: the store', () => {
  test('hold & accept: the active call moves to held, the new one becomes active', () => {
    let s: AppState = { ...initialState({ live: true }), activeCall: call('a', 'priya') };
    s = reducer(s, { type: 'HOLD_CALL', callId: 'a' });
    assert.equal(s.activeCall, null);
    assert.equal(s.heldCall?.callId, 'a');
    assert.equal(s.heldCall?.heldByMe, true);
    s = reducer(s, { type: 'SET_CALL', call: call('b', 'ravi') });
    assert.equal(s.activeCall?.callId, 'b');
    // a second hold while one is held does nothing (one held at most)
    assert.equal(reducer(s, { type: 'HOLD_CALL', callId: 'b' }), s);
  });

  test('swap trades places; patches reach the held call too', () => {
    let s: AppState = { ...initialState({ live: true }), activeCall: call('b', 'ravi'), heldCall: call('a', 'priya', { heldByMe: true }) };
    s = reducer(s, { type: 'SWAP_CALLS' });
    assert.equal(s.activeCall?.callId, 'a');
    assert.equal(s.activeCall?.heldByMe, false);
    assert.equal(s.heldCall?.callId, 'b');
    assert.equal(s.heldCall?.heldByMe, true);
    s = reducer(s, { type: 'PATCH_CALL', callId: 'b', patch: { heldByPeer: true } });
    assert.equal(s.heldCall?.heldByPeer, true);
  });

  test('ending the active call brings back the held one, still on hold; ending the held one keeps the active', () => {
    const base = { ...initialState({ live: true }), activeCall: call('b', 'ravi'), heldCall: call('a', 'priya', { heldByMe: true }) };
    const s = reducer(base, { type: 'END_CALL', callId: 'b' });
    assert.equal(s.activeCall?.callId, 'a');
    assert.equal(s.activeCall?.heldByMe, true);
    assert.equal(s.heldCall, null);
    const t = reducer(base, { type: 'END_CALL', callId: 'a' });
    assert.equal(t.activeCall?.callId, 'b');
    assert.equal(t.heldCall, null);
  });

  test('the waiting sheet: what it offers', () => {
    assert.deepEqual(waitingChoice(null, call('a', 'p'), null, false), { waiting: false, canHold: false, ends: null });
    assert.deepEqual(waitingChoice(inc('n'), null, null, false), { waiting: false, canHold: false, ends: null });
    assert.deepEqual(waitingChoice(inc('n'), call('a', 'p'), null, false), { waiting: true, canHold: true, ends: 'call' });
    // already one on hold: End & accept only
    assert.deepEqual(waitingChoice(inc('n'), call('a', 'p'), call('h', 'q'), false), { waiting: true, canHold: false, ends: 'call' });
    // in a group call: the room can be held (Hold & accept), once
    assert.deepEqual(waitingChoice(inc('n'), null, null, true), { waiting: true, canHold: true, ends: 'group' });
    assert.deepEqual(waitingChoice(inc('n'), null, null, true, true), { waiting: true, canHold: false, ends: 'group' });
    // a 1-to-1 call held while back in the group: End & accept only
    assert.equal(waitingChoice(inc('n'), null, call('h', 'q'), true).canHold, false);
    // my own call still ringing out: no hold
    assert.equal(waitingChoice(inc('n'), call('a', 'p', { phase: 'calling' }), null, false).canHold, false);
  });
});

describe('holding a group call', () => {
  test('my tracks pause while held and come back as I left them', () => {
    assert.equal(trackOn('audio', { muted: false, video: true }, true), false);
    assert.equal(trackOn('video', { muted: false, video: true }, true), false);
    assert.equal(trackOn('audio', { muted: false, video: true }, false), true);
    assert.equal(trackOn('audio', { muted: true, video: false }, false), false);
    assert.equal(trackOn('video', { muted: true, video: false }, false), false);
    assert.equal(trackOn('video', { muted: true, video: true }, false), true);
  });
  test('who is on hold', () => {
    assert.equal(isHeld(['u1', 'u2'], 'u2'), true);
    assert.equal(isHeld(['u1'], 'u2'), false);
    assert.equal(isHeld(undefined, 'u2'), false);
    assert.equal(isHeld([''], ''), false);
  });
  test('the room comes back only when no 1-to-1 call is left', () => {
    assert.equal(shouldResumeGroup(true, null, null), true);
    assert.equal(shouldResumeGroup(true, call('a', 'p'), null), false);
    assert.equal(shouldResumeGroup(true, null, call('h', 'q')), false);
    assert.equal(shouldResumeGroup(false, null, null), false);
  });
});

/** an engine double: enough of the real one for the pair */
function fakeEngine() {
  let st = { callId: null as string | null, handover: false, held: false, peerHeld: false };
  const subs = new Set<() => void>();
  const log: string[] = [];
  const e = {
    available: true,
    log,
    getState: () => st,
    subscribe: (l: () => void) => { subs.add(l); return () => void subs.delete(l); },
    attach: () => {},
    start: async (o: { callId: string }) => { st = { ...st, callId: o.callId }; log.push(`start ${o.callId}`); return true; },
    stop: () => { if (st.callId) log.push(`stop ${st.callId}`); st = { callId: null, handover: false, held: false, peerHeld: false }; },
    setHold: (who: 'me' | 'peer', on: boolean) => { st = { ...st, [who === 'me' ? 'held' : 'peerHeld']: on }; },
    onData: () => () => {},
    sendData: () => true,
  };
  return e;
}

describe('call waiting: two engines', () => {
  test('a held call keeps its connection while the new one starts on the other engine; swap and end', async () => {
    const made: ReturnType<typeof fakeEngine>[] = [];
    const pair = createCallPair(() => { const e = fakeEngine(); made.push(e); return e as unknown as ReturnType<typeof createCallEngine>; });
    const opts = (callId: string) => ({ callId, media: 'voice' as const, outgoing: false, lowData: false, iceServers: [] });
    pair.sync({ active: { callId: 'a' } });
    await pair.start(opts('a'));
    assert.deepEqual(pair.calls(), ['a', null]);
    // Hold & accept: a goes on hold, b starts elsewhere
    pair.sync({ held: { callId: 'a', me: true } });
    await pair.start(opts('b'));
    assert.deepEqual(pair.calls(), ['a', 'b']);
    assert.equal(made[0].getState().held, true);
    assert.equal(pair.getState().callId, 'b');
    // swap: b on hold, a active (and no longer paused)
    pair.sync({ active: { callId: 'a' }, held: { callId: 'b', me: true } });
    assert.equal(pair.getState().callId, 'a');
    assert.equal(made[0].getState().held, false);
    assert.equal(made[1].getState().held, true);
    // stop() ends only the active call, never the held one
    pair.stop();
    assert.deepEqual(pair.calls(), [null, 'b']);
    // the held call ended too: nothing left
    pair.sync({});
    assert.deepEqual(pair.calls(), [null, null]);
  });
});

describe('picture-in-picture', () => {
  test('video calls only, not while on hold', () => {
    assert.equal(pipWanted({ direct: { media: 'video', connected: true } }), true);
    assert.equal(pipWanted({ direct: { media: 'voice', connected: true } }), false);
    assert.equal(pipWanted({ direct: { media: 'video', connected: true, held: true } }), false);
    assert.equal(pipWanted({ direct: { media: 'video', connected: false } }), false);
    assert.equal(pipWanted({ room: { media: 'video', joined: true } }), true);
    assert.equal(pipWanted({ room: { media: 'voice', joined: true } }), false);
    assert.equal(pipWanted({}), false);
  });

  test('the config plugin marks the main activity', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { allowPip } = require('../plugins/withPingUpPip.js') as { allowPip: (m: unknown) => { manifest: { application: { activity: { $: Record<string, string> }[] }[] } } };
    const manifest = { manifest: { application: [{ $: {}, activity: [{ $: { 'android:name': '.MainActivity' }, 'intent-filter': [{ action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }], category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }] }] }] }] } };
    const a = allowPip(manifest).manifest.application[0].activity[0].$;
    assert.equal(a['android:supportsPictureInPicture'], 'true');
    assert.equal(a['android:resizeableActivity'], 'true');
  });
});

describe('live captions', () => {
  test('only well-formed caption messages are taken', () => {
    assert.deepEqual(parseCaption({ t: 'cc', text: '  hello   there ', final: true }), { t: 'cc', text: 'hello there', final: true });
    assert.equal(parseCaption({ t: 'cc', text: '   ', final: true }), null);
    assert.equal(parseCaption({ t: 'cc', text: 3, final: true }), null);
    assert.deepEqual(parseCaption({ t: 'cc-want', on: true }), { t: 'cc-want', on: true });
    assert.deepEqual(parseCaption({ t: 'cc-na', reason: 'weird' }), { t: 'cc-na', reason: 'error' });
    assert.equal(parseCaption('nope'), null);
    assert.equal((parseCaption({ t: 'cc', text: 'x'.repeat(1000), final: false }) as { text: string }).text.length, 300);
  });

  test('my phone captions my speech only while someone asks and my mic is on', () => {
    let s = emptyCaptions();
    assert.equal(shouldTranscribe(s, 0, { muted: false }), false);
    s = applyCaption(s, 'priya', { t: 'cc-want', on: true }, 1000);
    assert.deepEqual(liveWanters(s, 2000), ['priya']);
    assert.equal(shouldTranscribe(s, 2000, { muted: false }), true);
    assert.equal(shouldTranscribe(s, 2000, { muted: true }), false);
    assert.equal(shouldTranscribe(s, 2000, { muted: false, held: true }), false);
    assert.equal(captionsActive(s, 2000), true);
    // an ask that isn't repeated lapses (they left)
    assert.equal(shouldTranscribe(s, 1000 + WANT_TTL_MS, { muted: false }), false);
    s = applyCaption(s, 'priya', { t: 'cc-want', on: false }, 3000);
    assert.equal(captionsActive(s, 3000), false);
  });

  test('captions show for a while, and missing ones are explained', () => {
    let s = { ...emptyCaptions(), want: true, wantSince: 0 };
    assert.equal(captionProblem(s, 'priya', 'Priya', 1000), null);
    assert.match(captionProblem(s, 'priya', 'Priya', 20_000) ?? '', /update PingUp/);
    s = applyCaption(s, 'priya', { t: 'cc', text: 'hi there', final: true }, 21_000);
    assert.equal(visibleCaption(s, 'priya', 22_000), 'hi there');
    assert.equal(visibleCaption(s, 'priya', 30_000), null);
    s = applyCaption(s, 'ravi', { t: 'cc-na', reason: 'unavailable' }, 21_000);
    assert.match(captionProblem(s, 'ravi', 'Ravi', 22_000) ?? '', /Android 12/);
    // not asked: nothing shows
    assert.equal(visibleCaption({ ...s, want: false }, 'priya', 22_000), null);
  });

  test('my own phone: the toggle explains what it can do', () => {
    assert.match(localProblem(null) ?? '', /not available in this build/);
    assert.match(localProblem({ onDevice: false, tap: false, sdk: 30 }) ?? '', /Android 12/);
    assert.match(localProblem({ onDevice: true, tap: false, sdk: 31 }) ?? '', /Android 12/);
    assert.equal(localProblem({ onDevice: true, tap: true, sdk: 34 }), null);
  });
});

describe('add participant fails while a call is on hold', () => {
  test('the moved call ends: the held call becomes active, still held (Resume notice), and resumes', () => {
    let s: AppState = { ...initialState({ live: true }), activeCall: call('c', 'cara'), heldCall: call('b', 'bob', { heldByMe: true }) };
    // what live.ts does on call:ended for the moved call
    s = reducer(s, { type: 'END_CALL', callId: 'c' });
    s = reducer(s, { type: 'CLEAR_INCOMING_CALL', callId: 'c' });
    assert.equal(s.activeCall?.callId, 'b');
    assert.equal(s.activeCall?.heldByMe, true, 'CallHold shows Resume');
    assert.equal(s.heldCall, null);
    // Resume (holdCall(false) after the server's ok)
    s = reducer(s, { type: 'PATCH_CALL', callId: 'b', patch: { heldByMe: false } });
    assert.equal(s.activeCall?.heldByMe, false);
  });
});
