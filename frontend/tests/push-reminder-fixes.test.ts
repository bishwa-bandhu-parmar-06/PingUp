/// <reference types="node" />
/** Pushes built on the phone in every language, scheduled-failure links, and reminders for gone chats. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { toSafeRoute, gateRoute, takePendingLink } from '@/lib/deepLinks';
import { reminderChatGone, reminderHooks, remindersToCancel } from '@/lib/reminderHooks';

const ROOT = path.join(__dirname, '..');
const NOTIFY = path.join(ROOT, 'modules/pingup-notify/android/src/main');
const LOCALES = ['', '-hi', '-bn', '-mr', '-te', '-ta', '-gu', '-kn', '-ml', '-pa'];

function strings(file: string) {
  const xml = fs.readFileSync(file, 'utf8');
  const out = new Map<string, string>();
  for (const m of xml.matchAll(/<string name="([a-z_]+)"[^>]*>([^<]*)<\/string>/g)) out.set(m[1], m[2]);
  for (const m of xml.matchAll(/<plurals name="([a-z_]+)">([\s\S]*?)<\/plurals>/g)) out.set(m[1], m[2]);
  return out;
}
const placeholders = (s: string) => [...s.matchAll(/%(\d\$)?[ds]/g)].map((m) => m[0]).sort().join(',');

describe('push texts (string resources)', () => {
  const en = strings(path.join(NOTIFY, 'res/values/pingup_push.xml'));

  it('every language has every push string with the same placeholders', () => {
    for (const l of LOCALES.slice(1)) {
      const tr = strings(path.join(NOTIFY, `res/values${l}/pingup_push.xml`));
      assert.deepEqual([...tr.keys()].sort(), [...en.keys()].sort(), `values${l}`);
      for (const [k, v] of en) {
        assert.equal(placeholders(tr.get(k)!), placeholders(v), `values${l} ${k}`);
        if (l) assert.ok(tr.get(k)!.trim(), `values${l} ${k} empty`);
      }
    }
  });

  it('every resource the Kotlin code names exists', () => {
    const kt = fs.readdirSync(path.join(NOTIFY, 'java/app/pingup/notify')).map((f) => fs.readFileSync(path.join(NOTIFY, 'java/app/pingup/notify', f), 'utf8')).join('\n');
    const calls = strings(path.join(NOTIFY, 'res/values/pingup_calls.xml'));
    const telecom = strings(path.join(NOTIFY, 'res/values/pingup_telecom.xml'));
    const ringer = strings(path.join(NOTIFY, 'res/values/pingup_ringer.xml'));
    for (const m of kt.matchAll(/R\.(?:string|plurals)\.([a-z_]+)/g)) assert.ok(en.has(m[1]) || calls.has(m[1]) || telecom.has(m[1]) || ringer.has(m[1]), m[1]);
  });

  it('the phone handles every push type the server sends', () => {
    const svc = path.join(ROOT, '../backend/src/services');
    const sent = new Set<string>();
    for (const f of fs.readdirSync(svc)) {
      const src = fs.readFileSync(path.join(svc, f), 'utf8');
      if (!src.includes('push.sendToUser')) continue;
      for (const m of src.matchAll(/data: \{ type: (?:'([a-z_]+)'|r\.kind === 'reaction' \? 'reaction' : 'message')/g)) {
        if (m[1]) sent.add(m[1]);
        else { sent.add('reaction'); sent.add('message'); }
      }
    }
    assert.ok(sent.has('scheduled_failed') && sent.has('status_schedule_failed'), [...sent].join());
    const handler = fs.readFileSync(path.join(NOTIFY, 'java/app/pingup/notify/PingUpMessagingService.kt'), 'utf8');
    for (const type of sent) assert.ok(handler.includes(`"${type}"`), `unhandled push type ${type}`);
  });
});

describe('scheduled-failure links', () => {
  it('a failed scheduled message opens that chat\'s scheduled list', () => {
    assert.equal(toSafeRoute('pingup://scheduled/abc_123'), '/scheduled?chatId=abc_123');
    // the mapped route survives the cold-start re-check
    assert.equal(toSafeRoute('/scheduled?chatId=abc_123'), '/scheduled?chatId=abc_123');
    assert.equal(gateRoute(toSafeRoute('pingup://scheduled/abc_123'), { initial: true, signedIn: true }), '/');
    assert.equal(takePendingLink(), '/scheduled?chatId=abc_123');
  });
  it('nothing else rides along', () => {
    assert.equal(toSafeRoute('pingup://scheduled/a%2Fb'), '/');
    assert.equal(toSafeRoute('/scheduled?chatId=x&then=/settings'), '/');
    assert.equal(toSafeRoute('pingup://scheduled'), '/');
  });
  it('a failed scheduled status opens the scheduled statuses', () => {
    assert.equal(toSafeRoute('pingup://status-scheduled'), '/status-scheduled');
  });
});

describe('reminders for a deleted or cleared chat', () => {
  const P = 'msg-reminder:';
  const ids = [`${P}c1:m1`, `${P}c1:m2`, `${P}c10:m1`, `${P}c2:m9`, 'call-event:e1:5'];

  it('a deleted chat cancels all its reminders, and only its own', () => {
    assert.deepEqual(remindersToCancel(ids, P, 'c1'), [`${P}c1:m1`, `${P}c1:m2`]);
  });
  it('a cleared chat keeps the starred messages\' reminders', () => {
    assert.deepEqual(remindersToCancel(ids, P, 'c1', ['m2']), [`${P}c1:m1`]);
  });
  it('sign-out cancels every message reminder, never other alarms', () => {
    assert.deepEqual(remindersToCancel(ids, P), ids.slice(0, 4));
  });
  it('the hook passes the kept ids through', () => {
    const got: unknown[] = [];
    reminderHooks.bind((...a) => { got.push(a); });
    reminderHooks.gone('c1', undefined, ['m2']);
    reminderHooks.bind(null);
    assert.deepEqual(got, [['c1', undefined, ['m2']]]);
  });

  it('a tapped reminder for a gone chat toasts once the chat list is known', () => {
    const base = { fromReminder: true, found: false, listLoaded: true, waited: false };
    assert.equal(reminderChatGone(base), true);
    // still loading: wait, unless it waited long enough
    assert.equal(reminderChatGone({ ...base, listLoaded: false }), false);
    assert.equal(reminderChatGone({ ...base, listLoaded: false, waited: true }), true);
    // the chat is there, or it wasn't a reminder: the normal screen
    assert.equal(reminderChatGone({ ...base, found: true }), false);
    assert.equal(reminderChatGone({ ...base, fromReminder: false }), false);
  });
});

describe('reminder for a gone chat in the tablet split view', () => {
  const src = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  it('the reminder flag travels into the right pane, which closes itself', () => {
    assert.match(src('src/lib/splitChat.ts'), /select\(id: string, search = false, reminder = false\)/);
    const chat = src('src/app/chat/[id].tsx');
    assert.match(chat, /splitChat\.select\(safeId\(id\)!, search === '1', reminder === '1'\)/);
    assert.match(chat, /const fromReminder = embedded \? !!embedded\.reminder : routeParams\.reminder === '1'/);
    // closes the pane on wide screens, goes back on phones
    assert.match(chat, /toast\(t\('chat\.noLongerExists'\)\);\s*leave\(\);/);
    assert.match(src('src/app/(tabs)/chats.tsx'), /reminder: open\.reminder/);
  });
});
