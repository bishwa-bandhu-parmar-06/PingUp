/// <reference types="node" />
/** WhatsApp-style message notifications while PingUp is closed: launcher badge, decrypted text, inline reply. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { Chat, Message } from '@/data/types';
import { queuedTexts, restEmit } from '@/lib/bg/backgroundSync';
import { badgeMode, capabilities, fallbackWaitMs, FAILURE_PAUSE_MS, headlessAllowed, MAX_FAILURES, MUTABLE_REPLY_SDK, SERVICE_LIMIT_SDK } from '@/lib/bg/capsCore';
import { backgroundNotice, badgeCounts, previewText, replyBlock, replyIdOk, type NoticeInput } from '@/lib/bg/noticeCore';
import { ApiError } from '@/services/api/client';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const NATIVE = 'modules/pingup-notify/android/src/main/java/app/pingup/notify/';
const RES = 'modules/pingup-notify/android/src/main/res/';
const NOW = 1_800_000_000_000;

const chat = (over: Partial<Chat> = {}): Chat => ({ id: 'c1', type: 'direct', avatarId: 'u1', title: 'Priya', memberIds: ['me', 'u1'], unread: 0, preview: '', time: '', ...over });
const input = (over: Partial<NoticeInput> = {}): NoticeInput => ({
  kind: 'message', chat: chat(), message: { kind: 'text', text: 'see you at 6' }, sender: 'Priya',
  locked: false, request: false, reactionsOn: true, now: NOW, ...over,
});

describe('launcher badge counts', () => {
  it('counts unread per chat, leaving out muted, archived, left and locked chats', () => {
    const chats = [
      chat({ id: 'a', unread: 3 }),
      chat({ id: 'b', unread: 2, muted: true, mutedUntil: null }),
      chat({ id: 'c', unread: 4, archived: true }),
      chat({ id: 'd', unread: 1 }),
      chat({ id: 'e', unread: 5, type: 'group', left: true }),
      chat({ id: 'f', unread: 0 }),
      chat({ id: 'g', unread: 6, muted: true, mutedUntil: NOW - 1 }),
    ];
    const r = badgeCounts(chats, new Set(['d']), NOW);
    assert.deepEqual(r.counts, { a: 3, g: 6 });
    assert.deepEqual(r.skip.sort(), ['b', 'c', 'd', 'e']);
  });
  it('is empty after logout, and ignores ids native would not take', () => {
    assert.deepEqual(badgeCounts([chat({ id: 'a', unread: 2 })], new Set(), NOW, false), { counts: {}, skip: [] });
    assert.deepEqual(badgeCounts([chat({ id: 'x y', unread: 2 }), chat({ id: 'z', unread: 99_999 })], new Set(), NOW).counts, { z: 9999 });
  });
});

describe('what a decrypted notification says', () => {
  it('shows the real text with the sender, and the group name for groups', () => {
    assert.deepEqual(backgroundNotice(input()), { title: 'Priya', sender: 'Priya', text: 'see you at 6', group: false });
    const g = backgroundNotice(input({ chat: chat({ type: 'group', title: 'Family' }), sender: 'Ravi' }))!;
    assert.deepEqual(g, { title: 'Family', sender: 'Ravi', text: 'see you at 6', group: true });
  });
  it('labels media and never shows a view-once photo', () => {
    assert.equal(previewText('message', { kind: 'image' }), '📷 Photo');
    assert.equal(previewText('message', { kind: 'image', caption: 'beach' }), '📷 beach');
    assert.equal(previewText('message', { kind: 'voice' }), '🎤 Voice message');
    assert.equal(previewText('message', { kind: 'video' }), '🎥 Video');
    assert.equal(previewText('message', { kind: 'document' }), '📄 Document');
    assert.ok(!previewText('message', { kind: 'image', caption: 'secret', viewOnce: true }).includes('secret'));
  });
  it('a locked chat never shows who or what', () => {
    const n = backgroundNotice(input({ locked: true }))!;
    assert.equal(n.title, 'PingUp');
    assert.equal(n.sender, '');
    assert.ok(!n.text.includes('see you'));
  });
  it('message requests stay quiet, muted chats too unless an admin @everyone, reactions follow the setting', () => {
    assert.equal(backgroundNotice(input({ request: true })), null);
    assert.equal(backgroundNotice(input({ chat: chat({ muted: true, mutedUntil: null }) })), null);
    assert.ok(backgroundNotice(input({ chat: chat({ muted: true, mutedUntil: null }), mention: true })));
    assert.equal(backgroundNotice(input({ kind: 'reaction', emoji: '👍', reactionsOn: false })), null);
    assert.match(backgroundNotice(input({ kind: 'reaction', emoji: '👍' }))!.text, /👍/);
  });
});

describe('reply from the notification', () => {
  it('goes out unless locked, a request, a left group, admins-only, blocked or empty', () => {
    const o = { locked: false, request: false, blocked: [] as string[] };
    assert.equal(replyBlock(chat(), 'ok', o), null);
    assert.equal(replyBlock(chat(), '   ', o), 'empty');
    assert.equal(replyBlock(undefined, 'ok', o), 'missing');
    assert.equal(replyBlock(chat(), 'ok', { ...o, locked: true }), 'locked');
    assert.equal(replyBlock(chat(), 'ok', { ...o, request: true }), 'request');
    assert.equal(replyBlock(chat(), 'ok', { ...o, blocked: ['u1'] }), 'blocked');
    assert.equal(replyBlock(chat({ type: 'group', left: true }), 'ok', o), 'left');
    assert.equal(replyBlock(chat({ type: 'group', adminOnlyMessages: true, adminIds: [] }), 'ok', o), 'admins');
    assert.equal(replyBlock(chat({ type: 'group', adminOnlyMessages: true, adminIds: ['me'] }), 'ok', o), null);
  });
  it('uses the id native made, so a redelivered task sends it once', () => {
    assert.ok(replyIdOk('rmabc1234xyz'));
    for (const bad of ['', 'x123456789', 'r12', 'r../../etc', 42, null]) assert.ok(!replyIdOk(bad), String(bad));
  });
  it('sends queued texts in the background, leaves media for the app', () => {
    const m = (over: Partial<Message>): Message => ({ id: 'm', chatId: 'c1', senderId: 'me', kind: 'text', createdAt: 1, status: 'pending', ...over });
    const list = queuedTexts({ messages: { c1: [m({ id: 'a' }), m({ id: 'b', status: 'sent' }), m({ id: 'c', failed: true }), m({ id: 'd', kind: 'image', media: { mimeType: 'image/jpeg' } as Message['media'] }), m({ id: 'e', senderId: 'u1' })] } });
    assert.deepEqual(list.map((x) => x.id), ['a']);
  });
});

describe('relay over HTTP (no socket while closed: never shown online)', () => {
  it('maps send / ack to the REST fallbacks', async () => {
    const calls: [string, unknown][] = [];
    const emit = restEmit({ request: (async (p: string, o: { body?: unknown }) => { calls.push([p, o.body]); return { accepted: 1 }; }) as never });
    assert.deepEqual(await emit('relay:send', { chatId: 'c1' }), { ok: true, data: { accepted: 1 } });
    await emit('message:ack', { ids: ['x'] });
    assert.deepEqual(calls.map((c) => c[0]), ['/relay/send', '/relay/ack']);
    assert.equal((await emit('call:accept', {})).ok, false);
  });
  it('a refusal is an answer; offline or server trouble throws so the work waits', async () => {
    const refuse = restEmit({ request: (async () => { throw new ApiError(403, 'not_member', 'no'); }) as never });
    assert.deepEqual(await refuse('relay:send', {}), { ok: false, error: { code: 'not_member', message: 'no' } });
    for (const e of [new ApiError(0, 'network', 'offline'), new ApiError(503, 'internal', 'x'), new ApiError(401, 'unauthorized', 'x')]) {
      const emit = restEmit({ request: (async () => { throw e; }) as never });
      await assert.rejects(emit('relay:send', {}));
    }
  });
});

describe('native wiring', () => {
  const manifest = read('modules/pingup-notify/android/src/main/AndroidManifest.xml');
  const notifier = read(`${NATIVE}Notifier.kt`);
  it('declares the reply receiver and the headless service, both not exported', () => {
    assert.match(manifest, /<receiver\s+android:name="app\.pingup\.notify\.ReplyReceiver"\s+android:exported="false"/);
    assert.match(manifest, /<service\s+android:name="app\.pingup\.notify\.MessageTaskService"\s+android:exported="false"/);
    assert.ok(read(`${NATIVE}MessageTask.kt`).includes('HeadlessJsTaskService()'));
  });
  it('adds no permission: no dangerous one, and none on the new receiver / service', () => {
    const perms = [...manifest.matchAll(/uses-permission android:name="([^"]+)"/g)].map((m) => m[1]);
    for (const p of perms) assert.ok(!/SMS|CONTACTS|LOCATION|STORAGE|PHONE_STATE|CALL_LOG|WAKE_LOCK|BATTERY|SYSTEM_ALERT/.test(p), p);
    for (const name of ['ReplyReceiver', 'MessageTaskService']) {
      const tag = manifest.slice(manifest.indexOf(`app.pingup.notify.${name}`) - 40, manifest.indexOf(`app.pingup.notify.${name}`) + 120);
      assert.ok(!tag.includes('android:permission') && !tag.includes('foregroundServiceType'), name);
    }
  });
  it('chat notifications reply inline (RemoteInput), never for a locked chat', () => {
    const reply = read(`${NATIVE}ReplyReceiver.kt`);
    assert.ok(reply.includes('RemoteInput.Builder') && reply.includes('addRemoteInput'));
    assert.ok(read(`${NATIVE}Caps.kt`).includes('PendingIntent.FLAG_MUTABLE'), 'RemoteInput needs a mutable PendingIntent on Android 12+');
    assert.ok(reply.includes('setClass') || reply.includes('Intent(ctx, ReplyReceiver::class.java)'), 'explicit intent');
    const block = notifier.slice(notifier.indexOf('private fun postChat'), notifier.indexOf('fun showMyReply'));
    assert.ok(block.indexOf('ReplyReceiver.action') > block.indexOf('if (locked)'), 'reply only in the unlocked branch');
    assert.ok(!reply.match(/Log\.|println/), 'reply text is never logged');
  });
  it('badge number and MIUI count are set, the reflection is guarded', () => {
    assert.ok(notifier.includes('.setNumber(unread)') && notifier.includes('BADGE_ICON_SMALL'));
    const badge = read(`${NATIVE}Badge.kt`);
    const miui = badge.slice(badge.indexOf('fun applyMiui'));
    assert.ok(miui.includes('extraNotification') && miui.includes('setMessageCount'));
    assert.ok(miui.indexOf('try {') < miui.indexOf('getDeclaredField') && miui.includes('catch (_: Throwable)'));
  });
  it('the push starts the headless run; the task is registered before the app loads', () => {
    assert.ok(read(`${NATIVE}PingUpMessagingService.kt`).includes('MessageTask.onPush'));
    const index = read('index.js');
    assert.ok(index.indexOf("bg/registerTasks") < index.indexOf('expo-router/entry'));
    const name = /TASK = "(\w+)"/.exec(read(`${NATIVE}MessageTask.kt`))![1];
    assert.ok(read('src/lib/bg/registerTasks.ts').includes(`'${name}'`));
  });
  it('reply-failed text exists in all 10 languages', () => {
    for (const d of ['values', 'values-hi', 'values-bn', 'values-mr', 'values-te', 'values-ta', 'values-gu', 'values-kn', 'values-ml', 'values-pa']) {
      assert.match(read(`${RES}${d}/pingup_push.xml`), /name="pingup_push_reply_failed">[^<]+</, d);
    }
  });
  it('the open app takes the keys over from a headless run, and the background layer opens no socket', () => {
    assert.ok(read('src/store/AppStore.tsx').includes('bgRuntime.attachApp('));
    const bg = read('src/lib/bg/backgroundSync.ts');
    assert.ok(!bg.includes("from 'expo") && !bg.includes('socket.io-client\';\nimport { io'));
    assert.ok(!read('src/store/live.ts').match(/from 'expo/), 'live.ts stays free of Expo modules');
  });
});

describe('works on every phone: capabilities by (API level, maker)', () => {
  const matrix: [string, number, string][] = [['API 24', 24, 'motorola'], ['API 26', 26, 'Google'], ['Redmi 9A (API 29, MIUI 12)', 29, 'Xiaomi'], ['API 31', 31, 'OnePlus'], ['API 33', 33, 'Google'], ['Samsung A04 (API 34, One UI 6)', 34, 'samsung']];
  it('the matrix', () => {
    const got = Object.fromEntries(matrix.map(([name, sdk, maker]) => [name, capabilities(sdk, maker)]));
    assert.deepEqual(got['API 24'], { badge: 'number', mutableReply: false, inlineReply: true, serviceStartLimited: false, notifyPermission: false, messagingStyle: true });
    assert.deepEqual(got['API 26'], { badge: 'number', mutableReply: false, inlineReply: true, serviceStartLimited: true, notifyPermission: false, messagingStyle: true });
    assert.deepEqual(got['Redmi 9A (API 29, MIUI 12)'], { badge: 'miui', mutableReply: false, inlineReply: true, serviceStartLimited: true, notifyPermission: false, messagingStyle: true });
    assert.deepEqual(got['API 31'], { badge: 'number', mutableReply: true, inlineReply: true, serviceStartLimited: true, notifyPermission: false, messagingStyle: true });
    assert.deepEqual(got['API 33'], { badge: 'number', mutableReply: true, inlineReply: true, serviceStartLimited: true, notifyPermission: true, messagingStyle: true });
    assert.deepEqual(got['Samsung A04 (API 34, One UI 6)'], { badge: 'samsung', mutableReply: true, inlineReply: true, serviceStartLimited: true, notifyPermission: true, messagingStyle: true });
    assert.equal(capabilities(31, 'samsung').badge, 'samsung', 'A04 on Android 12');
  });
  it('badge per maker', () => {
    for (const m of ['Xiaomi', 'Redmi', 'POCO', ' xiaomi ']) assert.equal(badgeMode(m), 'miui', m);
    assert.equal(badgeMode('samsung'), 'samsung');
    for (const m of ['Google', 'OnePlus', 'vivo', 'OPPO', 'realme', '']) assert.equal(badgeMode(m), 'number', m);
  });
  it('a phone that fails to start JavaScript twice pauses, then tries again', () => {
    assert.ok(headlessAllowed(0, 0) && headlessAllowed(1, 0), 'one failure: retried on the next push');
    assert.ok(!headlessAllowed(2, 60_000));
    assert.ok(headlessAllowed(2, FAILURE_PAUSE_MS));
    assert.ok(fallbackWaitMs(true) > fallbackWaitMs(false) && fallbackWaitMs(true) < 10_000, 'inside the push / broadcast time');
  });
  it('native Caps.kt uses the same rules', () => {
    const kt = read(`${NATIVE}Caps.kt`);
    assert.match(kt, new RegExp(`MUTABLE_REPLY_SDK = ${MUTABLE_REPLY_SDK}\\b`));
    assert.match(kt, new RegExp(`SERVICE_LIMIT_SDK = ${SERVICE_LIMIT_SDK}\\b`));
    assert.match(kt, new RegExp(`MAX_FAILURES = ${MAX_FAILURES}\\b`));
    assert.match(kt, /FAILURE_PAUSE_MS = 30 \* 60_000L/);
    assert.match(kt, /"xiaomi", "redmi", "poco" -> "miui"/);
    assert.match(kt, /"samsung" -> "samsung"/);
    assert.match(kt, /if \(lowRam\) 9_500L else 8_000L/);
    assert.match(read(`${NATIVE}ReplyReceiver.kt`), /Caps\.replyFlags\(\)/);
    assert.match(read(`${NATIVE}MessageTask.kt`), /Caps\.headlessAllowed\(/);
  });
  it('Samsung badge broadcast and the JS hard stop are guarded', () => {
    const badge = read(`${NATIVE}Badge.kt`);
    const sam = badge.slice(badge.indexOf('private fun samsung'), badge.indexOf('fun applyMiui'));
    assert.ok(sam.includes('BADGE_COUNT_UPDATE') && sam.includes('badge_count_package_name') && sam.includes('catch (_: Throwable)'));
    const task = read(`${NATIVE}MessageTask.kt`);
    assert.ok(task.includes('postDelayed(hardStop') && task.includes('START_NOT_STICKY'), 'no wake lock left if JavaScript never starts');
  });
  it('an unsent notification reply waits in the chat box', () => {
    assert.ok(read('src/app/chat/[id].tsx').includes('nativeNotify.consumeReplyDraft(id)'));
    assert.ok(read(`${NATIVE}Notifier.kt`).includes('ReplyDrafts.markFailed'));
  });
});
