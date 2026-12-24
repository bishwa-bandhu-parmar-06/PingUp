import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canMarkRead, groupSizeText, kindLabel, membersHidden, mergeHits, mergeMessages, MIC_CANCEL_PX, MIC_LOCK_PX, micHoldAction, mustKeepMarks,
  PASSWORD_REMOVED_MESSAGE, partPostedText, plural, queuedCount, quoteOf, quoteText, statusSeen, statusTextStyle, waitForPictures,
} from '../src/components/screenLogic';
import { createSessionEnd } from '../src/components/sessionEnd';
import type { Message } from '../src/data/types';
import { BUBBLE_THEMES, DEFAULT_BUBBLE, resolveBubbles } from '../src/lib/bubbleThemeCore';
import { memberColors, memberNameColor } from '../src/theme/colors';
import { ACCENTS, contrast, inkOn, resolvePalette } from '../src/theme/palettes';

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const msg = (o: Partial<Message>) => ({ id: 'm', chatId: 'c', senderId: 'me', kind: 'text', text: '', createdAt: 0, status: 'sent', ...o }) as Message;

describe('chat screen decisions', () => {
  test('28/29: read receipts only while the chat can really be seen', () => {
    const seen = { focused: true, active: true, chatLocked: false, appLocked: false };
    assert.equal(canMarkRead(seen), true);
    for (const bad of [{ focused: false }, { active: false }, { chatLocked: true }, { appLocked: true }]) assert.equal(canMarkRead({ ...seen, ...bad }), false);
  });
  test('70: a quote says what the message was', () => {
    assert.equal(kindLabel(msg({ kind: 'video' })), 'Video');
    assert.equal(quoteText(msg({ kind: 'image' })), 'Photo');
    assert.equal(quoteText(msg({ kind: 'voice' })), 'Voice message');
    assert.equal(quoteText(msg({ kind: 'document', media: { fileName: 'bill.pdf' } as Message['media'] })), 'bill.pdf');
    assert.equal(quoteText(msg({ kind: 'video', caption: 'Goa' })), 'Goa');
    assert.deepEqual(quoteOf(msg({ id: 'v', senderId: 'a', kind: 'video' })), { id: 'v', senderId: 'a', text: 'Video', kind: 'video' });
  });
  test('109: failed messages are not counted as queued', () => {
    assert.equal(queuedCount([msg({ status: 'pending' }), msg({ status: 'pending', failed: true }), msg({ status: 'pending', senderId: 'a' }), msg({})]), 1);
  });
  test('44: whole-history hits and media join the loaded ones once, oldest first', () => {
    const at = (id: string, createdAt: number) => ({ id, createdAt });
    assert.deepEqual(mergeHits([at('c', 3), at('e', 5)], [at('e', 5), at('d', 4), at('a', 1)]), ['a', 'c', 'd', 'e']); // d: a loaded poll only the disk search matched
    const all = mergeMessages([msg({ id: '2', createdAt: 2, starred: true })], [msg({ id: '2', createdAt: 2 }), msg({ id: '1', createdAt: 1 })]);
    assert.deepEqual(all.map((m) => m.id), ['1', '2']);
    assert.equal(all[1].starred, true);
  });
  test('92: hint and action use the same distances', () => {
    assert.equal(micHoldAction(-MIC_CANCEL_PX, 0), 'cancel');
    assert.equal(micHoldAction(-MIC_CANCEL_PX + 1, 0), 'send');
    assert.equal(micHoldAction(0, -MIC_LOCK_PX), 'lock');
    assert.equal(micHoldAction(0, -MIC_LOCK_PX + 1), 'send');
  });
});

describe('editor and status', () => {
  test('11: blur, drawings, text and stickers must go out with the photo; only the music label may not', () => {
    assert.equal(mustKeepMarks({ strokes: [{}], overlays: [] }), true);
    assert.equal(mustKeepMarks({ strokes: [], overlays: [{ type: 'text' }] }), true);
    assert.equal(mustKeepMarks({ strokes: [], overlays: [{ type: 'card', card: 'music' }] }), false);
    assert.equal(mustKeepMarks(undefined), false);
  });
  test('image stickers: an export waits for every picture, and gives up after the limit', async () => {
    assert.equal(await waitForPictures([], 20).ready, true);
    const two = waitForPictures(['a', 'b'], 1000);
    two.loaded('a');
    two.loaded('a');
    assert.equal(await Promise.race([two.ready, new Promise((r) => setTimeout(() => r('waiting'), 20))]), 'waiting');
    two.loaded('b');
    assert.equal(await two.ready, true);
    const slow = waitForPictures(['a'], 20);
    assert.equal(await slow.ready, false);
  });
  test('58/135: counts read well', () => {
    assert.match(partPostedText(2, 3), /2 posted, 3 left/);
    assert.equal(plural(1, 'view'), '1 view');
    assert.equal(plural(2, 'reply', 'replies'), '2 replies');
  });
  test('132: long text statuses get smaller, new lines count too', () => {
    assert.equal(statusTextStyle('Hi').fontSize, 30);
    assert.ok(statusTextStyle('x'.repeat(700)).fontSize < statusTextStyle('x'.repeat(150)).fontSize);
    assert.ok(statusTextStyle('a\n'.repeat(12)).fontSize < 30);
  });
  test('73: a new item makes a seen person unseen again', () => {
    const s = { id: 's', viewed: true, items: [{ id: 'a' }, { id: 'b' }] };
    assert.equal(statusSeen(s, { a: 1 }), false);
    assert.equal(statusSeen(s, { a: 1, b: 1 }), true);
  });
});

describe('contrast', () => {
  test('134: member names are readable on every chat theme', () => {
    for (const mode of ['dark', 'light'] as const) {
      for (const id of [DEFAULT_BUBBLE, ...BUBBLE_THEMES.map((t) => t.id)]) {
        const { recv } = resolveBubbles(id, mode, resolvePalette(mode, 'maroon'));
        // one-letter ids reach every colour
        for (let i = 0; i < memberColors.length; i++) {
          const c = memberNameColor(String.fromCharCode(64 + i), recv);
          assert.ok(contrast(c, recv) >= 4.5, `${mode} ${id} ${c} on ${recv}`);
        }
      }
    }
  });
  test('110/135: text on the accent colour', () => {
    for (const mode of ['dark', 'light'] as const) {
      for (const a of ACCENTS) {
        const bg = resolvePalette(mode, a.id).accent;
        assert.ok(contrast(inkOn(bg), bg) >= 4.5, `${mode} ${a.id}`);
      }
    }
  });
});

describe('groups and signing in', () => {
  test('a group I left has no member list, not "1 member"', () => {
    assert.equal(membersHidden({ left: true, memberIds: [] }), true);
    assert.equal(membersHidden({ left: true, memberIds: ['me'] }), true);
    assert.equal(membersHidden({ left: true, memberIds: ['me', 'a'] }), false);
    assert.equal(membersHidden({ memberIds: ['me'] }), false);
    assert.doesNotMatch(groupSizeText({ left: true, memberIds: [] }), /0|members/);
    assert.equal(groupSizeText({ memberIds: ['me', 'a'] }), 'Group · 2 members');
  });
  test('a removed password is explained after Google and after an emailed code', () => {
    assert.match(PASSWORD_REMOVED_MESSAGE, /Sign-in methods/);
    assert.doesNotMatch(PASSWORD_REMOVED_MESSAGE, /Google/);
    for (const p of ['app/login.tsx', 'components/GoogleSignIn.tsx']) assert.match(src(p), /if \(r\.passwordRemoved\) toast\(PASSWORD_REMOVED_MESSAGE\)/, p);
  });
});

describe('wiring', () => {
  // like expo-router: an action that would remove a guarded screen changes nothing and tells its guard
  const stack = (screens: string[], guarded: string[], offWithState: boolean) => {
    const timers: { fn: () => void; ms: number }[] = [];
    let routes = [...screens];
    const on = new Set(guarded);
    const act = (next: string[]) => {
      const stopped = routes.filter((r) => !next.includes(r) && on.has(r));
      if (!stopped.length) { routes = next; return; }
      for (const r of stopped) timers.push({ ms: 0, fn: () => { on.delete(r); end.retry(); } });
    };
    const end = createSessionEnd((ended) => {
      act(routes.slice(0, 1));
      act([...routes.slice(0, -1), `login:${ended ?? ''}`]);
    }, (fn, ms) => { timers.push({ fn, ms }); });
    if (offWithState) end.subscribe(() => { if (end.ending()) on.clear(); });
    const drain = () => { for (let i = 0; timers.length && i < 50; i++) timers.sort((a, b) => a.ms - b.ms).shift()!.fn(); };
    return { end, drain, routes: () => routes };
  };
  test('52: a guarded screen under another one can’t keep a signed-out person in the app', () => {
    for (const offWithState of [true, false]) {
      const s = stack(['tabs', 'editor', 'mentions'], ['editor'], offWithState);
      s.end.start('signed_in_elsewhere');
      s.end.start(); // the log out button's own call keeps the reason
      s.drain();
      assert.deepEqual(s.routes(), ['login:signed_in_elsewhere']);
      assert.equal(s.end.ending(), false);
    }
  });
  test('52: a guard that never lifts can’t retry forever', () => {
    let calls = 0;
    const timers: (() => void)[] = [];
    const end = createSessionEnd(() => { calls++; end.retry(); }, (fn) => { timers.push(fn); });
    end.start();
    for (let i = 0; timers.length && i < 500; i++) timers.shift()!();
    assert.equal(calls, 21);
    assert.equal(end.ending(), false);
  });
  test('unsaved ticks: lists load through a ref, never again on a store update', () => {
    for (const p of ['app/status-audience.tsx', 'app/close-friends.tsx', 'app/status-mentions.tsx', 'app/about.tsx', 'app/status-scheduled.tsx', 'app/media-preview.tsx', 'app/(tabs)/calls.tsx', 'components/status/StatusShare.tsx']) {
      assert.doesNotMatch(src(p), /\}, \[[^\]]*\b(getStatusAudience|getCloseFriends|aboutHistory|refreshCalls|toast)\b[^\]]*\]\)/, p);
    }
    assert.doesNotMatch(src('app/status-audience.tsx'), /\[latest, kind, setting, state\.live\]/);
  });
  test('blur: the solid band is always drawn, before the mosaic', () => {
    const c = src('components/editor/EditCanvas.tsx');
    assert.ok(c.indexOf('stroke="#202024"') > 0 && c.indexOf('stroke="#202024"') < c.indexOf('<SvgImage'));
    assert.doesNotMatch(c, /!pixelUri/);
  });
  test('52: every session end clears the screen history', () => {
    assert.match(src('components/leaveGuard.ts'), /canDismiss\(\)\) router\.dismissAll\(\);\n\s*router\.replace/);
    for (const p of ['app/_layout.tsx', 'app/account.tsx', 'app/complete-profile.tsx', 'app/consent.tsx', 'components/AppLockOverlay.tsx', 'components/LogoutDialog.tsx']) {
      assert.match(src(p), /goToLogin\(/, p);
      assert.doesNotMatch(src(p), /replace\((\{ pathname: )?'\/login'/, p);
    }
  });
  test('72: pickers don’t trip the App lock', () => {
    for (const p of ['app/new-group.tsx', 'app/group-info/[id].tsx', 'app/new-status.tsx', 'app/notification-tone.tsx', 'app/profile-qr.tsx', 'components/WallpaperPicker.tsx', 'components/status/MusicPicker.tsx', 'components/status/StatusCamera.tsx']) {
      const lines = src(p).split('\n').filter((l) => /launch(Camera|ImageLibrary)Async\(|getDocumentAsync\(/.test(l));
      assert.ok(lines.length, p);
      for (const line of lines) assert.match(line, /withSystemUi\(/, p);
    }
  });
  test('57: polls and documents pass long press on', () => {
    assert.match(src('components/PollCard.tsx'), /onLongPress=\{onLongPress\}/);
    assert.match(src('components/MediaBits.tsx'), /onLongPress=\{onLongPress\}/);
  });
  test('80: the profile link route is registered', () => {
    assert.match(src('app/_layout.tsx'), /name="u\/\[username\]"/);
    assert.match(src('app/u/[username].tsx'), /parseProfileCode\(/);
  });
});
