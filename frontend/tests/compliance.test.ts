/// <reference types="node" />
/** Play Store / DPDP / IT Rules compliance: legal documents bundled in the app, report evidence, the consent
 *  payload and the Keystore entries account deletion must wipe. Pure TS — no React Native. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { Message } from '@/data/types';
import { createDeviceKV, E2EE_SECURE_ENTRIES, e2eeSecureKey, type SecureStoreLike } from '@/lib/e2ee/store';
import { evidenceFrom, isServerId, LEGAL_DOCS, LEGAL_INDEX, LEGAL_MIN_AGE, LEGAL_VERSION, MAX_REPORT_EVIDENCE, REPORT_REASONS } from '@/lib/legal';
import type { LegalBlock, LegalSpan } from '@/lib/legalTypes';
import type { SqlDb } from '@/lib/storage/catalog';

const text = (blocks: LegalBlock[]) =>
  blocks
    .flatMap((b): LegalSpan[] => ('text' in b ? b.text : 'items' in b ? b.items.flat() : 'rows' in b ? [...b.head.flat(), ...b.rows.flat(2)] : []))
    .map((s) => s.s)
    .join(' ');

describe('bundled legal documents', () => {
  it('every document is present, titled, filled in and indexed', () => {
    assert.deepEqual(Object.keys(LEGAL_DOCS).sort(), ['deletion', 'grievance', 'guidelines', 'privacy', 'terms']);
    assert.deepEqual(LEGAL_INDEX.map((d) => d.id).sort(), Object.keys(LEGAL_DOCS).sort());
    for (const [id, doc] of Object.entries(LEGAL_DOCS)) {
      assert.ok(doc.title.length > 3, id);
      assert.ok(doc.blocks.length > 5, `${id} has content`);
      assert.ok(!text(doc.blocks).includes('{{'), `${id}: every {{TOKEN}} substituted`);
    }
    assert.match(LEGAL_VERSION, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(LEGAL_MIN_AGE, 18);
  });

  it('the privacy policy covers what Play, DPDP and the IT Rules require', () => {
    const p = text(LEGAL_DOCS.privacy.blocks);
    for (const must of ['end-to-end encrypted', 'Grievance Officer', 'Data Protection Board', 'Nominate', 'delete your account', '/account/delete', 'Contacts', '30 days', '14 days', '24 hours', '180 days']) {
      assert.ok(p.includes(must), `privacy policy mentions “${must}”`);
    }
    const t = text(LEGAL_DOCS.terms.blocks);
    for (const must of ['Rule 3(1)(b)', 'Grievance Officer', 'cannot provide message', 'Report']) assert.ok(t.includes(must), `terms mention “${must}”`);
  });

  it('links are only http(s) or mailto', () => {
    for (const doc of Object.values(LEGAL_DOCS)) {
      const spans = doc.blocks.flatMap((b): LegalSpan[] => ('text' in b ? b.text : 'items' in b ? b.items.flat() : 'rows' in b ? b.rows.flat(2) : []));
      for (const s of spans.filter((x) => x.t === 'link')) assert.match(s.href!, /^(https?:|mailto:)/);
    }
  });
});

describe('report evidence', () => {
  const me = '0b6f1a52-6a65-4bb4-9f2c-2f6b5b4d1c11';
  const them = '8e7f2c1e-1a7c-4bde-9a55-0e2b1b3a4c5d';
  const msg = (over: Partial<Message>): Message => ({ id: 'm', chatId: 'c', senderId: them, kind: 'text', createdAt: Date.UTC(2026, 11, 20), ...over }) as Message;

  it('maps “me”, skips deleted/system rows, maps kinds and keeps only the newest', () => {
    const list = [
      msg({ id: 'a', text: 'hello' }),
      msg({ id: 'b', senderId: 'me', text: 'stop' }),
      msg({ id: 'c', deleted: true, text: 'gone' }),
      msg({ id: 'd', kind: 'system', text: 'joined' }),
      msg({ id: 'e', kind: 'voice' }),
      msg({ id: 'f', kind: 'viewOnce', caption: 'pic' }),
    ];
    const ev = evidenceFrom(list, me);
    assert.deepEqual(ev.map((e) => e.messageId), ['a', 'b', 'e', 'f']);
    assert.equal(ev[1].senderId, me);
    assert.equal(ev[2].kind, 'audio');
    assert.equal(ev[3].kind, 'image');
    assert.equal(ev[3].text, 'pic');
    assert.equal(ev[0].sentAt, '2026-12-20T00:00:00.000Z');
    const many = evidenceFrom(Array.from({ length: 30 }, (_, i) => msg({ id: `x${i}` })), me);
    assert.equal(many.length, MAX_REPORT_EVIDENCE);
    assert.equal(many.at(-1)!.messageId, 'x29');
  });

  it('demo ids never reach the server as user ids', () => {
    assert.equal(evidenceFrom([msg({ senderId: 'p1' })], me)[0].senderId, null);
    assert.equal(isServerId('p1'), false);
    assert.equal(isServerId(them), true);
    assert.equal(new Set(REPORT_REASONS.map((r) => r.value)).size, REPORT_REASONS.length);
  });
});

describe('account deletion wipes every Keystore entry', () => {
  it('createDeviceKV only ever writes the entries the wipe knows about', async () => {
    const written = new Set<string>();
    const ss: SecureStoreLike = {
      getItemAsync: async () => null,
      setItemAsync: async (k) => { written.add(k); },
      deleteItemAsync: async () => {},
    };
    const raw = new DatabaseSync(':memory:');
    const db: SqlDb = {
      execAsync: async (sql) => { raw.exec(sql); },
      runAsync: async (sql, p) => { const r = raw.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
      getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => raw.prepare(sql).all(...p) as T[],
      getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (raw.prepare(sql).get(...p) as T | undefined) ?? null,
    };
    const owner = 'user/../1';
    const kv = createDeviceKV({ secure: ss, db, owner });
    await kv.set('identity', '{}');
    await kv.set('session:x', '{}');
    const expected = new Set(E2EE_SECURE_ENTRIES.map((k) => e2eeSecureKey(owner, k)));
    for (const k of written) assert.ok(expected.has(k), `${k} would survive account deletion`);
    assert.ok(written.size > 0);
  });
});

/** Play Console answers (Data safety, permissions declaration) depend on these: change them together. */
describe('Google Play permissions and honest UI', () => {
  const app = (JSON.parse(readFileSync('app.json', 'utf8')) as { expo: { android: { permissions: string[]; blockedPermissions: string[] } } }).expo.android;
  const P = (n: string) => `android.permission.${n}`;

  it('high-risk permissions PingUp doesn’t need are blocked, never requested', () => {
    for (const n of ['SYSTEM_ALERT_WINDOW', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_AUDIO', 'READ_MEDIA_VISUAL_USER_SELECTED', 'WRITE_CONTACTS', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK']) {
      assert.ok(app.blockedPermissions.includes(P(n)), `${n} is blocked`);
      assert.ok(!app.permissions.includes(P(n)), `${n} isn't requested`);
    }
    for (const n of ['READ_SMS', 'READ_CALL_LOG', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'QUERY_ALL_PACKAGES', 'MANAGE_EXTERNAL_STORAGE']) assert.ok(!app.permissions.includes(P(n)), n);
  });

  it('no screen offers a feature that doesn’t exist', () => {
    const files = (readdirSync('src', { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'));
    for (const f of files) {
      const ui = readFileSync(`src/${f}`, 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, ''); // comments may mention it
      assert.doesNotMatch(ui, /coming soon|not available yet/i, f);
    }
    for (const gone of ['proxy', 'live-location', 'app-language']) assert.ok(!files.some((f) => f.replace(/\\/g, '/') === `app/${gone}.tsx`), gone);
  });

  it('a store build without an https server is refused (it would ship as the offline demo)', async () => {
    const { releaseProblem } = (await import('../plugins/withReleaseGuard.js')).default as unknown as { releaseProblem(e: Record<string, string>): string | null };
    const prod = { EAS_BUILD_PROFILE: 'production' };
    assert.match(releaseProblem(prod)!, /not set/);
    assert.match(releaseProblem({ ...prod, EXPO_PUBLIC_API_URL: 'http://192.168.1.2:4000' })!, /https/);
    assert.equal(releaseProblem({ ...prod, EXPO_PUBLIC_API_URL: 'https://api.example.com' }), null);
    assert.equal(releaseProblem({ EAS_BUILD_PROFILE: 'preview' }), null);
  });

  it('other people’s status updates can be reported', () => {
    assert.match(readFileSync('src/app/status/[id].tsx', 'utf8'), /label="Report this status"/);
  });
});
