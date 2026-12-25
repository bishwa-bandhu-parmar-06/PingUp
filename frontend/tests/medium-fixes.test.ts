/// <reference types="node" />
/** The medium fixes of 2026-12-25: one voice note at a time, admins-only groups, menus and lists that scroll, statuses
 *  that wait for their file, locked chats, and settings kept after signing in again. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import type { createCallEngine } from '../src/lib/rtc/engine';
import type { Message } from '@/data/types';
import { setLocale, translate } from '@/i18n/core';
import { withoutLocked } from '@/lib/chatLockCore';
import { micReady } from '@/lib/micReady';
import { createOneAtATime } from '@/lib/oneAtATime';
import { createCallPair } from '@/lib/rtc/callPair';
import { selectionActions } from '@/lib/selection';

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const between = (s: string, a: string, b: string) => { const i = s.indexOf(a); assert.ok(i >= 0, a); return s.slice(i, s.indexOf(b, i)); };

describe('voice notes', () => {
  const player = (log: string[], name: string, dead = false) => ({ pause: () => { if (dead) throw new Error('released'); log.push(name); } });
  it('starting one pauses the other', () => {
    const log: string[] = [];
    const one = createOneAtATime();
    const [a, b] = [player(log, 'a'), player(log, 'b')];
    one.started(a);
    one.started(a);
    assert.deepEqual(log, []);
    one.started(b);
    assert.deepEqual(log, ['a']);
    one.gone(a); // not the current one
    one.started(a);
    assert.deepEqual(log, ['a', 'b']);
  });
  it('a player that is gone is never touched, and one already released does no harm', () => {
    const log: string[] = [];
    const one = createOneAtATime();
    const a = player(log, 'a');
    one.started(a);
    one.gone(a);
    one.started(player(log, 'x', true));
    one.started(player(log, 'c'));
    assert.deepEqual(log, []);
  });
});

describe('first video after allowing the microphone', () => {
  it('waits until the screen knows, but never for ever', async () => {
    let on = false;
    let done = false;
    const w = micReady(() => on, 2000, 10).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(done, false);
    on = true;
    await w;
    const t0 = Date.now();
    await micReady(() => false, 90, 0);
    assert.ok(Date.now() - t0 < 1000);
  });
  it('both cameras use it', () => {
    for (const f of ['app/camera.tsx', 'components/status/StatusCamera.tsx']) assert.match(src(f), /if \(mic\) await micReady\(micOn\)/, f);
  });
});

describe('a group where only admins send', () => {
  const m = { id: '1', chatId: 'g', senderId: 'u', kind: 'text', text: 'hi', createdAt: 1, status: 'read' } as Message;
  it('offers no Reply, but still reactions and Forward', () => {
    const a = selectionActions([m], 2, { canSend: true, canReply: false });
    assert.deepEqual([a.reply, a.react, a.forward], [false, true, true]);
    assert.equal(selectionActions([m], 2, { canSend: true, canReply: true }).reply, true);
    assert.equal(selectionActions([m], 2, {}).reply, true);
  });
  it('the photo viewer never says "Reply sent" there', () => {
    const v = src('app/media-viewer.tsx');
    assert.match(v, /const canSend = canReact && !\(isGroup && chat\.adminOnlyMessages && !amAdmin\)/);
    assert.match(between(v, 'const sendReply', 'const react'), /!canSend\) return;/);
  });
});

describe('screen sharing across two calls', () => {
  it('a new share waits until the other call stopped its own', async () => {
    const log: string[] = [];
    const engine = (name: string) => ({
      getState: () => ({ callId: null, handover: false, held: false, peerHeld: false }), subscribe: () => () => {}, attach: () => {}, onData: () => () => {}, stop: () => {}, setHold: () => {},
      stopScreenShare: async () => { await new Promise((r) => setTimeout(r, 5)); log.push(`stop ${name}`); },
      startScreenShare: async () => { log.push(`start ${name}`); return true; },
    });
    let n = 0;
    const pair = createCallPair(() => engine('ab'[n++]) as unknown as ReturnType<typeof createCallEngine>);
    await pair.startScreenShare();
    assert.deepEqual(log, ['stop b', 'start a']);
    log.length = 0;
    await pair.stopAllShares();
    assert.deepEqual(log.sort(), ['stop a', 'stop b']);
  });
});

describe('"code sent"', () => {
  afterEach(() => setLocale('en'));
  it('is one language in all ten, with the minutes', () => {
    const seen = new Set<string>();
    for (const l of ['en', 'hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'ml', 'pa'] as const) {
      setLocale(l);
      for (const count of [1, 10]) {
        const s = translate('auth.codeSentNote', { count });
        assert.doesNotMatch(s, /[{}]/, l);
        assert.match(s.replace(/6/, ''), /\p{Nd}/u, l); // (Bengali has its own digits)
        if (l !== 'en') assert.doesNotMatch(s, /[A-Za-z]/, l);
        seen.add(s);
      }
    }
    assert.equal(seen.size, 20);
  });
});

describe('locked chats', () => {
  it('a message request is not counted as one', () => {
    assert.equal(withoutLocked([{ id: 'request' }, { id: 'chat' }], new Set<string>()).length, 2);
    assert.match(src('app/(tabs)/chats.tsx'), /const lockedCount = state\.chats\.length - withoutLocked\(state\.chats, locked\)\.length;/);
  });
  it('contact info and the settings page close when the chats lock again', () => {
    const info = src('app/contact-info/[id].tsx');
    assert.match(info, /if \(!lockKnown \|\| mustUnlock\) return <Screen>\{null\}<\/Screen>;/);
    assert.ok(info.indexOf('mustUnlock) return') < info.indexOf('if (!chat) return'));
    const settings = src('app/chat-lock-settings.tsx');
    assert.match(settings, /if \(!unlocked\) return <Screen>\{null\}<\/Screen>;/);
    assert.match(settings, /useLockHold\(unlocked,/);
  });
});

describe('signing in', () => {
  it('leaves no sign-in screen under Chats', () => {
    assert.match(between(src('lib/nav.ts'), 'home:', '600)'), /dismissAll\(\);\n\s+router\.replace\('\/chats'\)/);
    for (const f of ['app/login.tsx', 'app/forgot-password.tsx', 'app/complete-profile.tsx', 'app/profile-setup.tsx', 'app/consent.tsx', 'components/GoogleSignIn.tsx']) {
      assert.match(src(f), /nav\.home\(\)/, f);
      assert.doesNotMatch(src(f), /replace\([^)]*'\/chats'/, f);
    }
  });
  it('reads the settings kept on this phone again, the read receipt colour too', () => {
    const effect = between(src('store/AppStore.tsx'), '// call settings are saved on this phone', '/** in-flight deliveries');
    for (const k of ['callPrefs', 'localSettings', 'readTick']) assert.ok(effect.includes(`getPref('${k}')`), k);
    assert.match(effect, /\[dispatch, myId\]\)/);
    assert.match(src('store/AppStore.tsx'), /setPref\('readTick', value\)/);
  });
});

describe('statuses and long lists', () => {
  it('the bar waits for the photo, video, voice or song', () => {
    for (const f of ['app/status/[id].tsx', 'app/my-status.tsx']) {
      const s = src(f);
      assert.match(s, /paused=\{held \|\| mediaLoading \|\| songLoading\}/, f);
      for (const c of ['StatusVideo', 'StatusVoice', 'StatusMusicLoop']) assert.match(s, new RegExp(`<${c} key=\\{[^}]+\\} onLoading=`), `${f} ${c}`);
    }
  });
  it('while typing a reply, a tap closes the keyboard; a draft never moves to another update', () => {
    const s = src('app/status/[id].tsx');
    assert.match(s, /typing \? Keyboard\.dismiss\(\) : go\(\)/);
    assert.match(s, /onPress=\{tap\(prev\)\}/);
    assert.match(s, /onPress=\{tap\(next\)\}/);
    assert.match(s, /setReplyKey\(key\);\n\s+setReply\(''\);/);
  });
  it('⋮ menus and the group sheets scroll', () => {
    assert.match(between(src('components/Sheets.tsx'), 'export function PopupMenu', 'Attachment sheet'), /maxHeight:[\s\S]*<ScrollView/);
    const g = src('app/group-info/[id].tsx');
    for (const k of ['contacts', 'requests', 'lists']) assert.match(between(g, `sheet === '${k}'`, '</BottomSheet>'), /<ScrollView/, k);
  });
});
