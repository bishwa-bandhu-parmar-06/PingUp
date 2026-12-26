/// <reference types="node" />
/** Group calls: resent signals, the room count with knocking, add-people errors, a missed ring or move. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { setLocale } from '@/i18n/core';
import callExtras from '@/i18n/strings/callExtras';
import { addErrorText, lostCallRoom, notRungText, retryableSignal, roomLeft, roomPeople, sendWithRetry, SIGNAL_RETRY_MS } from '@/lib/rtc/groupCallCore';

const src = (f: string) => readFileSync(f, 'utf8');
type A = { ok: true } | { ok: false; error: { code: string } };
const refused = (code: string): A => ({ ok: false, error: { code } });

describe('refused call signals are sent again', () => {
  it('rate_limited: resent after 200, 500 and 1000 ms, then given up', async () => {
    const waits: number[] = [];
    let sends = 0;
    const r = await sendWithRetry(async () => { sends++; return refused('rate_limited'); }, { still: () => true, wait: async (ms) => { waits.push(ms); } });
    assert.equal(sends, 4);
    assert.deepEqual(waits, [...SIGNAL_RETRY_MS]);
    assert.deepEqual(waits, [200, 500, 1000]);
    assert.equal(r?.ok, false);
  });
  it('stops once it gets through', async () => {
    let sends = 0;
    const r = await sendWithRetry(async (): Promise<A> => (++sends < 2 ? refused('rate_limited') : { ok: true }), { still: () => true, wait: async () => {} });
    assert.equal(sends, 2);
    assert.equal(r?.ok, true);
  });
  it('a real refusal is not resent', async () => {
    let sends = 0;
    await sendWithRetry(async () => { sends++; return refused('not_in_call'); }, { still: () => true, wait: async () => {} });
    assert.equal(sends, 1);
    assert.equal(retryableSignal('offline'), true);
    assert.equal(retryableSignal('timeout'), true);
    assert.equal(retryableSignal('forbidden'), false);
  });
  it('a stale signal (connection gone, newer offer) is not resent', async () => {
    let sends = 0;
    await sendWithRetry(async () => { sends++; return refused('rate_limited'); }, { still: () => false, wait: async () => {} });
    assert.equal(sends, 1);
  });
  it('groupCall resends ICE candidates, offers and answers', () => {
    const g = src('src/lib/groupCall.ts');
    assert.doesNotMatch(g, /void port\?\.emit\('gcall:signal'/, 'no fire-and-forget signal');
    assert.match(g, /sendWithRetry\(async \(\) => port\?\.emit\('gcall:signal', \{ roomId, to: userId, kind: 'ice'/);
    assert.match(g, /sendWithRetry\(async \(\) => port\?\.emit\('gcall:signal', \{ roomId, to, kind, sdp/);
    // RN rewrites localDescription with every candidate: a description counter decides what is latest
    assert.match(g, /e\.desc === desc/, 'only the latest offer / answer is resent');
  });
});

describe('room places count people knocking', () => {
  it('joined + ringing + knocking, each once', () => {
    const room = { joined: ['me', 'a'], ringing: ['b'], knocking: ['c'] };
    assert.deepEqual(roomPeople(room), ['me', 'a', 'b', 'c']);
    assert.equal(roomLeft(room, 4), 0);
    assert.equal(roomLeft({ joined: ['me'], ringing: [], knocking: ['c'] }, 4), 2);
    assert.equal(roomLeft({ joined: ['me', 'a', 'b'], ringing: ['b'], knocking: [] }, 4), 1);
    assert.equal(roomLeft({ joined: ['me', 'a', 'b', 'c'], ringing: ['d'], knocking: [] }, 4), 0, 'never negative');
  });
  it('the picker and the call screen use it', () => {
    assert.match(src('src/app/new-call.tsx'), /roomLeft\(room, MAX_CALL_PEOPLE\)/);
    assert.match(src('src/app/new-call.tsx'), /new Set\(adding && room \? roomPeople\(room\)/);
    assert.match(src('src/app/call/group.tsx'), /const full = roomLeft\(room, MAX_CALL_PEOPLE\) === 0/);
  });
});

describe('add-people errors are translated', () => {
  it('each server code has its own text, unknown ones a generic one', () => {
    setLocale('en');
    assert.equal(addErrorText('busy', 4), 'They’re on another call');
    assert.equal(addErrorText('too_many_participants', 4), 'Calls can have up to 4 people');
    assert.equal(addErrorText('user_unavailable', 4), 'They can’t be added to this call right now');
    assert.equal(addErrorText('in_group_call', 4), 'Leave the group call on hold first');
    assert.equal(addErrorText('no_participants', 4), 'Pick someone who isn’t in this call yet');
    assert.equal(addErrorText('on_hold', 4), 'Resume the call first');
    assert.equal(addErrorText('weird', 4), 'Couldn’t add people. Try again.');
    assert.equal(addErrorText(undefined, 4), 'Couldn’t add people. Try again.');
  });
  it('in every language', () => {
    for (const l of ['hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'ml', 'pa'] as const) {
      setLocale(l);
      for (const code of ['busy', 'user_unavailable', 'no_participants', 'weird']) {
        const text = addErrorText(code, 4);
        assert.ok(text && !/[A-Za-z]{4,}/.test(text), `${l} ${code}: ${text}`);
      }
      assert.ok(notRungText(['x'], [], () => 'Asha')?.includes('Asha'));
      for (const k of ['addBusy', 'addUnavailable', 'addNobody', 'addFailed', 'addNotRung', 'addSomeNotRung'] as const) assert.ok(callExtras[l][k], `${l}.${k}`);
    }
    setLocale('en');
  });
  it('neither add path shows the server’s English text', () => {
    const live = src('src/store/live.ts');
    assert.doesNotMatch(live, /r\.error\.code === 'on_hold' \? callErrorText\(r\.error\.code\) : r\.error\.message/);
    assert.match(live, /addErrorText\(r\.error\.code, MAX_ROOM_PEOPLE\)/);
    const add = /async add\(userIds[\s\S]*?\n {2}\},/.exec(src('src/lib/groupCall.ts'))?.[0] ?? '';
    assert.match(add, /addErrorText\(r\.error\.code, MAX_CALL_PEOPLE\)/);
    assert.doesNotMatch(add, /toast\(r\.error\.message\)/);
  });
});

describe('people who weren’t rung', () => {
  it('one, several, or everyone rings', () => {
    setLocale('en');
    const name = (id: string) => ({ a: 'Asha', b: 'Bo' })[id] ?? id;
    assert.equal(notRungText(['a', 'b'], ['b'], name), 'Couldn’t ring Asha · they’re on another call');
    assert.equal(notRungText(['a', 'b'], [], name), 'Couldn’t ring everyone · some are on another call');
    assert.equal(notRungText(['a', 'b'], ['a', 'b'], name), null);
    assert.equal(notRungText(['a'], undefined, name), null, 'an older server says nothing');
  });
  it('both add paths tell', () => {
    assert.match(src('src/store/live.ts'), /notRungText\(userIds, r\.data\.rung/);
    assert.match(src('src/lib/groupCall.ts'), /notRungText\(userIds, r\.data\?\.rung, nameOf\)/);
  });
});

describe('double tap on Add in the picker', () => {
  it('a second tap does nothing while the first is under way, and it goes back once', () => {
    const s = src('src/app/new-call.tsx');
    const adding = /if \(adding\) \{[\s\S]*?\n {4}\}/.exec(s)?.[0] ?? '';
    assert.match(adding, /if \(busyRef\.current\) return;\s*busyRef\.current = true;/);
    assert.equal(adding.match(/nav\.back\(\)/g)?.length, 1);
    assert.match(adding, /busyRef\.current = false;/, 'a failure lets them try again');
    assert.match(s, /onPress=\{\(\) => go\('voice'\)\} disabled=\{busy\}/);
  });
});

describe('a missed move into the group call room', () => {
  it('the 1-to-1 call is gone but I’m in the room it became: enter it', () => {
    assert.deepEqual(lostCallRoom('c1', { roomId: 'c1', state: 'joined' }), { roomId: 'c1', state: 'joined' });
    assert.deepEqual(lostCallRoom('c1', { roomId: 'c1', state: 'moving' }), { roomId: 'c1', state: 'moving' });
    assert.deepEqual(lostCallRoom('c1', { roomId: 'r9', callId: 'c1', state: 'joined' }), { roomId: 'r9', state: 'joined' });
  });
  it('otherwise the call really ended', () => {
    assert.equal(lostCallRoom('c1', null), null);
    assert.equal(lostCallRoom('c1', undefined), null);
    assert.equal(lostCallRoom('c1', { roomId: 'other', state: 'joined' }), null, 'another group call');
    assert.equal(lostCallRoom('c1', { roomId: 'c1', state: 'ringing' }), null);
  });
  it('checkCall enters the room (no "Call ended") and a resent call:to-group is ignored', () => {
    const live = src('src/store/live.ts');
    const check = /async function checkCall\(\)[\s\S]*?\n {2}\}\r?\n/.exec(live)?.[0] ?? '';
    assert.match(check, /lostCallRoom\(mine, group\)/);
    assert.match(check, /enterMovedRoom\(mine, moved\.roomId\)\)\)\) \{[\s\S]*?\} else if \(mine && !direct\) \{\s*if \(getState\(\)\.activeCall\?\.callId === mine\) toast\(t\('store\.callEnded'\)\)/);
    assert.match(live, /emitWithAck<CallMove\['room'\]>\('gcall:rejoin', \{ roomId \}\)/);
    assert.match(live, /if \(movedCalls\.has\(callId\)\) return;/);
    assert.match(live, /activeCall\?\.callId !== p\.callId \|\| movedCalls\.has\(p\.callId\)\) return;/);
  });
});

describe('a group ring after a cold start isn’t lost', () => {
  it('the host listens at once and never unsubscribes when my id arrives', () => {
    const h = src('src/components/GroupCallHost.tsx');
    assert.match(h, /groupCall\.attach\(callControls\.group, \{ myId: groupCall\.myId/);
    assert.match(h, /\}, \[ready\]\); \/\/ eslint-disable-line react-hooks\/exhaustive-deps/);
    assert.match(h, /groupCall\.identify\(id \?\? ''\)/);
    assert.doesNotMatch(h, /\.then\(\(id\) => \{\s*if \(cancelled\) return;\s*groupCall\.attach/, 'no attach after an async id');
  });
  it('events before my id is known are held, then handled', () => {
    const g = src('src/lib/groupCall.ts');
    assert.match(g, /if \(me\) onEvent\(event, d\);\s*else if \(early\.length < 100\) early\.push/);
    assert.match(g, /off = p\?\.on\(onPortEvent\)/);
    assert.match(g, /identify\(myId: string\) \{[\s\S]*?for \(const \[ev, d\] of held\) onEvent\(ev, d\)/);
  });
  it('a ring before anyone listens is kept for the first listener', () => {
    const live = src('src/store/live.ts');
    assert.match(live, /if \(!groupListeners\.size && ev === 'gcall:incoming'\) earlyRing = /);
    assert.match(live, /if \(ring && Date\.now\(\) - ring\.at < RING_LIMIT_MS\) cb\('gcall:incoming', ring\.p\)/);
  });
  it('still ringing on the server + a pending lock-screen Answer: ring from it, and the Answer is used', () => {
    const h = src('src/components/GroupCallHost.tsx');
    assert.match(h, /r\?\.group\?\.state === 'ringing' && !again \? launchCallAction\(\) : null/);
    assert.match(h, /groupCall\.ringFromNotice\(\{ roomId: a\.callId, media: a\.media, from: a\.callerId, chatId: a\.chatId \}\)/);
    const g = src('src/app/call/group.tsx');
    assert.match(g, /nativeNotify\.onCallAction\(\(\) => setTimeout\(answerIfAsked, 0\)\)/);
    assert.match(g, /action\.remove\(\)/);
  });
  it('still ringing on the server: ring again from the server’s saved copy first', () => {
    const h = src('src/components/GroupCallHost.tsx');
    assert.match(h, /r\.group\.incoming \? groupCall\.ringAgain\(r\.group\.incoming\) : false/);
    const g = src('src/lib/groupCall.ts');
    assert.match(g, /ringAgain\(incoming: Record<string, unknown>\) \{\s*if \(state\.room \|\| state\.incoming[^\n]*\s*onPortEvent\('gcall:incoming', incoming\)/);
  });
});
