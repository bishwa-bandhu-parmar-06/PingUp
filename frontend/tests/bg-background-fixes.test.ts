/// <reference types="node" />
/** Background messages while Vaanio is closed or the phone is locked: reply drafts, push timing, reaction lines,
 *  edit / delete lines, one decrypting layer at a time, mark-as-read, names. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { Chat } from '@/data/types';
import { createSerial, cryptoLock } from '@/lib/e2ee/cryptoLock';
import { updateLines, type StoredChat } from '@/lib/bg/linesCore';
import { bgNames, buildNameMap, parseNameMap } from '@/lib/bg/namesCore';
import { mayMarkRead, noticeId } from '@/lib/bg/noticeCore';
import { createReadMemo } from '@/lib/bg/readsCore';
import { draftsToFail, replyResultOf, settleReply, takeDrafts, type ReplyDraft } from '@/lib/bg/replyDraftsCore';
import { bgRuntime, type MessageRuntime } from '@/lib/bg/runtime';
import { notifyLines } from '@/lib/notifyLineHooks';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const NATIVE = 'modules/pingup-notify/android/src/main/java/app/pingup/notify/';
const between = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from) + from.length));

const draft = (over: Partial<ReplyDraft>): ReplyDraft => ({ id: 'r1', chatId: 'c1', text: 'hi', at: 1, st: 'sending', ...over });

describe('HIGH 1: a notification reply is never sent twice', () => {
  it('the chat screen takes only failed replies, once (sending / queued ones are not offered)', () => {
    const drafts = [draft({ id: 'ra', st: 'sending' }), draft({ id: 'rb', st: 'failed', text: 'two', at: 2 }), draft({ id: 'rc', st: 'failed', text: 'one', at: 1 }), draft({ id: 'rd', chatId: 'c2', st: 'failed' })];
    const first = takeDrafts(drafts, 'c1');
    assert.equal(first.text, 'one\ntwo');
    assert.deepEqual(first.left.map((d) => d.id), ['ra', 'rd']);
    // consuming again (a second mount) gives nothing: idempotent
    assert.equal(takeDrafts(first.left, 'c1').text, '');
    // (A) tapped right after replying: the run is still sending it → the composer stays empty
    assert.equal(takeDrafts([draft({ st: 'sending' })], 'c1').text, '');
  });
  it('a reply still pending after the wait is queued (sent from the database), not "Not sent"', () => {
    assert.equal(replyResultOf('pending'), 'queued');
    assert.equal(replyResultOf('sent'), 'sent');
    assert.equal(replyResultOf('failed'), 'failed');
    assert.equal(replyResultOf('gone'), 'failed');
    // (B) queued: the draft goes at once, so the composer can never refill with text that was delivered later
    const r = settleReply([draft({})], 'c1', 'r1', 'queued');
    assert.deepEqual(r, { drafts: [], notice: 'none' });
  });
  it('native mirrors it: drafts keyed by reply id, take() returns only failed ones, queued/sent remove the draft', () => {
    const rr = read(`${NATIVE}ReplyReceiver.kt`);
    const take = between(rr, 'fun take(', 'fun failOwned');
    assert.match(take, /optString\("st"\) == FAILED/);
    assert.match(rr, /fun save\(ctx: Context, chatId: String, replyId: String, text: String\)/);
    assert.match(rr, /putString\(replyId, j\.toString\(\)\)/);
    const n = read(`${NATIVE}Notifier.kt`);
    const done = between(n, 'fun replyDone(', 'fun updateChatLines');
    assert.match(done, /if \(result == "failed"\) changed = ReplyDrafts\.markFailed\(ctx, id\)/);
    assert.match(done, /ReplyDrafts\.remove\(ctx, id\)/);
    assert.match(read(`${NATIVE}PingUpNotifyModule.kt`), /Function\("replyResult"\)/);
    const task = read('src/lib/bg/messageTask.ts').replace(/\r\n/g, '\n');
    assert.ok(task.indexOf('await rt.flush();\n  done(replyResultOf(st))') > 0, 'saved to the database before it is reported queued');
  });
});

describe('MEDIUM 6 / LOW 8: only the run that owns a reply can fail it; one draft per reply', () => {
  it('a finishing run fails only its own replies that are still sending', () => {
    const drafts = [draft({ id: 'ra' }), draft({ id: 'rb' }), draft({ id: 'rc', st: 'failed' })];
    assert.deepEqual(draftsToFail(drafts, ['ra', 'rc']).map((d) => d.id), ['ra']);
    // a sync run owns no reply: nothing is failed
    assert.deepEqual(draftsToFail(drafts, []), []);
  });
  it('two quick replies: the first succeeding keeps the second; the second failing shows "Not sent"', () => {
    const two = [draft({ id: 'ra', text: 'one' }), draft({ id: 'rb', text: 'two', at: 2 })];
    const a = settleReply(two, 'c1', 'ra', 'sent');
    assert.deepEqual(a.drafts.map((d) => d.id), ['rb']);
    assert.equal(a.notice, 'repost', 'still waiting on the second: the notification stays');
    const b = settleReply(a.drafts, 'c1', 'rb', 'failed');
    assert.equal(b.notice, 'not_sent');
    assert.equal(takeDrafts(b.drafts, 'c1').text, 'two');
    // all sent: the notification goes
    assert.equal(settleReply([draft({})], 'c1', 'r1', 'sent').notice, 'cancel');
    // a late "failed" after JavaScript already answered: nothing changes
    assert.deepEqual(settleReply([], 'c1', 'r1', 'failed'), { drafts: [], notice: 'none' });
  });
  it('native: no global failUnsent; the service and runHere fail only their own reply ids', () => {
    const task = read(`${NATIVE}MessageTask.kt`);
    const rr = read(`${NATIVE}ReplyReceiver.kt`);
    assert.ok(!task.includes('failUnsent') && !rr.includes('fun failUnsent'));
    assert.ok(!between(task, 'fun ended(', '\n  }').includes('ReplyDrafts'), 'a run end never touches replies');
    assert.match(task, /extras\.getString\("replyId"\)\?\.let \{ synchronized\(owned\) \{ owned\.add\(it\) \} \}/);
    assert.match(between(task, 'override fun onDestroy', '\n  }'), /ReplyDrafts\.failOwned\(applicationContext, mine\)/);
    assert.match(between(task, 'fun runHere', 'private fun begin'), /extras\.getString\("replyId"\)\?\.let \{ ReplyDrafts\.failOwned\(ctx, listOf\(it\)\) \}/);
    assert.match(between(rr, 'fun failOwned', '\n  }\n'), /== SENDING/);
    // the "You: …" line carries its reply id; a sent one's line goes, the others stay
    assert.match(read(`${NATIVE}Notifier.kt`), /if \(replyId != null\) mine\.put\("r", replyId\)/);
  });
});

describe('HIGH 2: the push thread is never held up', () => {
  const svc = read(`${NATIVE}PingUpMessagingService.kt`);
  const onMsg = between(svc, 'override fun onMessageReceived', 'private fun wake');
  it('alert (calls first), then wake, then the ✓✓ off-thread; no blocking HTTP on the push thread', () => {
    const h = onMsg.indexOf('handle(d)');
    const w = onMsg.indexOf('wake(d)');
    const a = onMsg.indexOf('DeliveryAck.sendAsync(');
    assert.ok(h > 0 && h < w && w < a, 'handle → wake → ack');
    assert.ok(!/DeliveryAck\.send\(/.test(onMsg));
  });
  it('the ✓✓ runs on its own executor with short timeouts and one retry', () => {
    const ack = read(`${NATIVE}DeliveryAck.kt`);
    assert.match(ack, /CONNECT_MS = 3_000/);
    assert.match(ack, /READ_MS = 3_000/);
    assert.match(ack, /Executors\.newSingleThreadExecutor/);
    assert.match(ack, /pool\.execute \{ if \(!send\(app, to, token\)\) send\(app, to, token\) \}/);
  });
  it('the in-push fallback runs on its own thread, never blocking the FCM thread', () => {
    const task = read(`${NATIVE}MessageTask.kt`);
    const onPush = between(task, 'fun onPush', 'fun onRead');
    assert.match(onPush, /if \(!start\(ctx, extras\)\) runAside\(ctx, extras\)/);
    assert.ok(!onPush.includes('runHere('));
    assert.match(between(task, 'fun runAside', '\n  }'), /Thread\(\{ try \{ runHere\(/);
  });
});

describe('HIGH 3: a reaction is one line, one sound', () => {
  it('the push and the decrypted reaction use the same id (the relay id)', () => {
    const e = { kind: 'reaction' as const, message: { id: 'm1' }, from: 'u1', relayId: 'cabc123' };
    assert.equal(noticeId(e), 'cabc123');
    assert.equal(noticeId({ ...e, kind: 'message' }), 'm1');
    // stable without a relay id (older saved inbox rows), and never an unsafe id
    assert.equal(noticeId({ ...e, relayId: undefined }), noticeId({ ...e, relayId: undefined }));
    assert.equal(noticeId({ ...e, relayId: '../x' }), 'rx_m1_u1');
  });
  it('wiring: push keeps mid for reactions, the inbox keeps the relay id, both notification paths use noticeId', () => {
    assert.match(read(`${NATIVE}PingUpMessagingService.kt`), /val mid = d\["mid"\]\?\.takeIf/);
    const sec = read('src/store/secure.ts');
    assert.match(sec, /mid: env\.messageId/);
    assert.match(sec, /emoji: p\.emoji, relayId: env\.mid/);
    assert.match(read('src/lib/bg/messageTask.ts'), /n\.text, noticeId\(e\)\)/);
    assert.match(read('src/store/AppStore.tsx'), /messageId: noticeId\(e\)/);
  });
});

describe('MEDIUM 4: edits and deletes reach the notification', () => {
  const stored: StoredChat = { count: 2, lines: [{ m: 'a', s: 'Priya', t: 'secret', p: true }, { m: 'b', s: 'Priya', t: 'hi', p: false }, { me: true, t: 'ok', r: 'r1' }] };
  it('delete removes the line quietly; the last message line gone cancels the notification', () => {
    const r = updateLines(stored, ['a'], null, false);
    assert.equal(r.action, 'post');
    assert.equal(r.removed, 1);
    assert.deepEqual(r.stored.lines.map((l) => l.m ?? 'me'), ['b', 'me']);
    assert.equal(r.stored.count, 1);
    assert.equal(updateLines(r.stored, ['b'], null, false).action, 'cancel');
    assert.equal(updateLines(stored, ['a', 'b'], null, false).action, 'cancel', 'disappearing: several at once');
  });
  it('edit replaces the text by message id; a locked chat never takes text; unknown ids change nothing', () => {
    const r = updateLines(stored, ['b'], 'hello', false);
    assert.equal(r.action, 'post');
    assert.equal(r.stored.lines[1].t, 'hello');
    assert.equal(r.stored.lines[1].p, true);
    assert.equal(updateLines(stored, ['b'], 'hello', true).action, 'none');
    assert.equal(updateLines(stored, ['zz'], null, false).action, 'none');
    // my own reply line is never touched
    assert.equal(updateLines(stored, ['r1'], null, false).action, 'none');
  });
  it('wiring: secure.ts reports delete / edit / purge, nativeNotify binds it, native has updateChatLines', () => {
    const sec = read('src/store/secure.ts');
    assert.match(between(sec, "case 'delete': {", "case 'vote'"), /notifyLines\.changed\(chatId, \[p\.id\], null\)/);
    assert.match(between(sec, "case 'edit': {", "case 'keep'"), /notifyLines\.changed\(chatId, \[p\.id\], previewText\('message', out\.m\)\)/);
    assert.match(between(sec, 'async purgeExpired()', 'const files'), /notifyLines\.changed\(/);
    assert.ok(!sec.match(/from 'expo/));
    assert.match(read('src/lib/nativeNotify.ts'), /notifyLines\.bind\(/);
    const n = read(`${NATIVE}Notifier.kt`);
    assert.match(n, /fun updateChatLines\(ctx: Context, chatId: String, messageIds: List<String>, text: String\?\)/);
    assert.match(between(n, 'fun updateChatLines', 'private const val K_SHOWN'), /postChat\(ctx, chatId, stored, true\)/);
    assert.match(read(`${NATIVE}Badge.kt`), /fun decrement\(/);
  });
  it('the hook never throws into the decrypt path', () => {
    const seen: [string, string[], string | null][] = [];
    notifyLines.bind((c, ids, t) => { seen.push([c, ids, t]); });
    notifyLines.changed('c1', [], null);
    notifyLines.changed('c1', ['a'], null);
    notifyLines.bind(() => { throw new Error('native gone'); });
    assert.doesNotThrow(() => notifyLines.changed('c1', ['a'], 'x'));
    notifyLines.bind(null);
    assert.deepEqual(seen, [['c1', ['a'], null]]);
  });
});

describe('MEDIUM 5: one decrypting layer at a time', () => {
  it('the shared lock runs one operation at a time per account, in order, even after a failure', async () => {
    const lock = cryptoLock('acct-test');
    assert.equal(cryptoLock('acct-test'), lock, 'one queue per account across instances');
    const log: string[] = [];
    let active = 0;
    const op = (name: string, ms: number, fail = false) => lock.run(async () => {
      active++;
      assert.equal(active, 1, 'never two at once');
      log.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`${name}:end`);
      active--;
      if (fail) throw new Error('boom');
      return name;
    });
    const results = await Promise.allSettled([op('app', 20, true), op('headless', 1), op('app2', 5)]);
    assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled']);
    assert.deepEqual(log, ['app:start', 'app:end', 'headless:start', 'headless:end', 'app2:start', 'app2:end']);
  });
  it('another account does not wait', async () => {
    const a = createSerial();
    let release!: () => void;
    void a.run(() => new Promise<void>((r) => { release = r; }));
    assert.equal(await cryptoLock('other-acct').run(async () => 'free'), 'free');
    release();
  });
  it('halt ordering: the app halts the headless layer before taking over, and halts itself on detach', async () => {
    const events: string[] = [];
    const layer = (name: string, app: boolean): MessageRuntime & { stop: () => void } => ({
      live: { halt: () => events.push(`${name}.halt`), syncInBackground: async () => true, send: () => {}, markRead: () => {}, wake: () => {} } as unknown as MessageRuntime['live'],
      dispatch: () => {}, getState: () => ({}) as never, flush: async () => {}, app,
      stop: () => events.push(`${name}.stop`),
    });
    // an in-flight headless encrypt finishes before the app's first one (same lock)
    const lock = cryptoLock('halt-test');
    const order: string[] = [];
    const inflight = lock.run(async () => { await new Promise((r) => setTimeout(r, 10)); order.push('headless-op'); });
    bgRuntime.setBackground(layer('headless', false));
    const detach = bgRuntime.attachApp(layer('app', true));
    const appOp = lock.run(async () => { order.push('app-op'); });
    await Promise.all([inflight, appOp]);
    assert.deepEqual(order, ['headless-op', 'app-op']);
    assert.equal(bgRuntime.current()?.app, true);
    // a later push while the app layer is alive: the new headless layer stops at once
    bgRuntime.setBackground(layer('late', false));
    detach();
    assert.equal(bgRuntime.current(), null);
    assert.deepEqual(events, ['headless.stop', 'late.stop', 'app.halt']);
  });
  it('wiring: every E2ee instance uses the shared lock; the app halts its layer when it detaches', () => {
    const client = read('src/lib/e2ee/client.ts');
    assert.match(client, /cryptoLock\(deps\.myId\(\)\)\.run\(fn\)/);
    assert.ok(!client.includes('let chain: Promise'), 'no per-instance queue left');
    assert.match(between(read('src/lib/bg/runtime.ts'), 'attachApp(', 'current:'), /r\.live\.halt\(\)/);
    assert.match(read('src/store/AppStore.tsx'), /detachRuntime\(\)/);
  });
});

describe('LOW 7: Mark as read works while Vaanio is closed', () => {
  it('a short run sends the receipts, only when my read-receipt setting is known', () => {
    assert.equal(mayMarkRead({ app: true }), true);
    assert.equal(mayMarkRead({ app: false }), false);
    assert.equal(mayMarkRead({ app: false, receiptsKnown: () => false }), false);
    assert.equal(mayMarkRead({ app: false, receiptsKnown: () => true }), true);
    const recv = read(`${NATIVE}NotifyActionReceiver.kt`);
    assert.match(between(recv, 'ACTION_MARK_READ ->', 'ACTION_DECLINE ->'), /MessageTask\.onRead\(context, it\)/);
    const task = read('src/lib/bg/messageTask.ts');
    assert.match(task, /if \(d\.mode === 'read'\) return guard\(\(\) => read\(d\)\)/);
    assert.match(between(task, 'async function read(', 'let running'), /if \(mayMarkRead\(rt\)\) rt\.live\.markRead\(chatId\)/);
    assert.match(read('src/lib/bg/backgroundSync.ts'), /a\.key === 'readReceipts'\) receipts = true/);
  });
  it('the badge never brings back a count for a chat read on the notification', () => {
    const memo = createReadMemo(60_000);
    memo.add(['a'], 0);
    const sync = { counts: { a: 3, b: 1 }, skip: [] };
    assert.deepEqual(memo.apply(sync, [{ id: 'a', unread: 3 }, { id: 'b', unread: 1 }], 1_000).counts, { b: 1 });
    // the app's state caught up: forgotten, its own count wins again
    memo.apply(sync, [{ id: 'a', unread: 0 }], 2_000);
    assert.equal(memo.has('a'), false);
    memo.add(['a'], 0);
    assert.deepEqual(memo.apply(sync, [{ id: 'a', unread: 3 }], 60_000).counts, { a: 3, b: 1 }, 'after the hold a new message counts');
    assert.match(read('src/components/WidgetHost.tsx'), /nativeReads\.apply\(badgeCounts\(/);
    assert.match(read('src/lib/notifier.ts'), /nativeReads\.add\(reads, Date\.now\(\)\)/);
  });
});

describe('LOW 9: background notifications use the names the app shows', () => {
  const chat = (over: Partial<Chat>): Chat => ({ id: 'c1', type: 'direct', avatarId: 'u1', title: 'Server Name', memberIds: ['me', 'u1'], unread: 0, preview: '', time: '', ...over });
  const saved: Record<string, string> = { u1: 'Mom', u2: 'Ravi (work)' };
  it('builds chat and member names from the phonebook, never for self chats', () => {
    const m = buildNameMap('me1', [chat({}), chat({ id: 'g1', type: 'group', title: 'Family', memberIds: ['me', 'u2', 'u3'] }), chat({ id: 's', isSelf: true })], (c) => saved[c.avatarId] ?? c.title, (u) => saved[u]);
    assert.deepEqual(m, { owner: 'me1', chats: { c1: 'Mom' }, people: { u2: 'Ravi (work)' } });
  });
  it('another account\'s map is ignored; the app names win, the server name is the fallback', () => {
    const json = JSON.stringify({ owner: 'me1', chats: { c1: 'Mom' }, people: { u2: 'Ravi (work)' } });
    assert.equal(parseNameMap(json, 'me2'), null);
    assert.equal(parseNameMap('{bad', 'me1'), null);
    const m = parseNameMap(json, 'me1');
    assert.deepEqual(bgNames(m, 'c1', 'u1', false, { title: 'Server Name', sender: 'Server Name' }), { title: 'Mom', sender: 'Mom' });
    assert.deepEqual(bgNames(m, 'g1', 'u2', true, { title: 'Family', sender: 'Ravi K' }), { title: 'Family', sender: 'Ravi (work)' });
    assert.deepEqual(bgNames(m, 'g1', 'u9', true, { title: 'Family', sender: 'X' }), { title: 'Family', sender: 'X' });
    assert.deepEqual(bgNames(null, 'c1', 'u1', false, { title: 'S', sender: 'S' }), { title: 'S', sender: 'S' });
  });
  it('saved on the phone only (prefs), read by the headless run', () => {
    const host = read('src/components/WidgetHost.tsx');
    assert.match(host, /getCatalog\(\)\.setPref\(NAMES_PREF, json\)/);
    assert.ok(!/api|fetch\(/.test(between(host, 'const savedNames', 'return null')), 'never sent to the server');
    assert.match(read('src/lib/bg/messageTask.ts'), /getCatalog\(\)\.getPref\(NAMES_PREF\)/);
  });
});
