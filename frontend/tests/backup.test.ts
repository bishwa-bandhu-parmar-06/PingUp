/// <reference types="node" />
/** Chat backup & restore + the privacy guard between accounts on one phone. */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { Message } from '@/data/types';
import { backupFileName, decodeBackup, deriveBackupKey, encodeBackup, newKdf, ownerTag, passphraseProblem, readHeader } from '@/lib/backup/format';
import { createBackupManager, FOREIGN_BACKUP_TTL_MS, PENDING_DELETION_KEY, type BackupFs } from '@/lib/backup/manager';
import type { SqlDb } from '@/lib/storage/catalog';
import { createMessageDb } from '@/lib/storage/messageDb';

const TINY = { N: 16, r: 8, p: 1 }; // fast scrypt for tests (the app uses 2^15)
const ALICE = 'u_alice';
const BOB = 'u_bob';
const PASS = 'correct horse battery';

function sqlite(): SqlDb {
  const db = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}
/** The backup folder: survives a reinstall when passed to the next "phone" (Android Auto Backup / exported copy). */
function memFs(files = new Map<string, Uint8Array>()): BackupFs & { files: Map<string, Uint8Array> } {
  return {
    files,
    list: async () => [...files.keys()],
    read: async (n) => { const f = files.get(n); if (!f) throw new Error('missing'); return f; },
    write: async (n, b) => void files.set(n, b),
    remove: async (n) => void files.delete(n),
    size: async (n) => files.get(n)?.length,
  };
}
function memKV() {
  const m = new Map<string, string>();
  return {
    m,
    prefs: { get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: string) => void m.set(k, v) },
    secrets: { getItemAsync: async (k: string) => m.get(k) ?? null, setItemAsync: async (k: string, v: string) => void m.set(k, v), deleteItemAsync: async (k: string) => void m.delete(k) },
  };
}
/** One install of the app: its own SQLite file, prefs and Keystore; the backup folder may be shared. */
function phone(fs = memFs(), clock = { t: 1_700_000_000_000 }) {
  const db = createMessageDb(sqlite());
  const prefs = memKV();
  const keystore = memKV();
  const mgr = createBackupManager({ fs, prefs: prefs.prefs, secrets: keystore.secrets, data: db, now: () => clock.t, kdfCost: TINY });
  return { db, fs, mgr, clock, prefs, keystore };
}

let n = 0;
const msg = (chatId: string, over: Partial<Message> = {}): Message => ({ id: `m${++n}`, chatId, senderId: 'me', kind: 'text', text: `hello ${n}`, createdAt: 1_000 + n, status: 'read', ...over });

async function seed(p: ReturnType<typeof phone>, owner: string, list: Message[]) {
  p.db.setOwner(owner);
  await p.db.upsert(list);
}

describe('backup file format', () => {
  it('round-trips, binds the owner, and rejects a wrong passphrase or tampering', async () => {
    const kdf = newKdf(TINY);
    const key = await deriveBackupKey(PASS, kdf);
    const payload = { v: 1, ownerId: ALICE, createdAt: 5, messages: [msg('c1')], unread: { c1: 2 } };
    const file = encodeBackup(key, kdf, payload);

    // the user id is not written in clear anywhere in the file
    assert.equal(Buffer.from(file).includes(ALICE), false);
    assert.equal(readHeader(file).header.owner, ownerTag(ALICE));
    assert.deepEqual(decodeBackup(file, key, ALICE), payload);

    assert.throws(() => decodeBackup(file, key, BOB), /foreign_backup/);
    const wrong = await deriveBackupKey('not the passphrase', kdf);
    assert.throws(() => decodeBackup(file, wrong, ALICE), /wrong_passphrase/);
    const tampered = file.slice();
    tampered[tampered.length - 1] ^= 1;
    assert.throws(() => decodeBackup(tampered, key, ALICE), /wrong_passphrase/);
    assert.throws(() => readHeader(new Uint8Array(64)), /not_a_backup/);
  });
  it('is never plaintext: message text does not appear in the file', async () => {
    const kdf = newKdf(TINY);
    const file = encodeBackup(await deriveBackupKey(PASS, kdf), kdf, { v: 1, ownerId: ALICE, createdAt: 1, messages: [msg('c1', { text: 'top secret plan' })], unread: {} });
    assert.equal(Buffer.from(file).includes('top secret plan'), false);
  });
  it('passphrase rules', () => {
    assert.notEqual(passphraseProblem('short'), '');
    assert.equal(passphraseProblem('long enough'), '');
    assert.equal(passphraseProblem('long enough', 'different!'), 'Passphrases don’t match');
  });
});

describe('same account signs in again', () => {
  it('keeps the local history on this phone (logout never wipes it) and restores nothing over it', async () => {
    const p = phone();
    await seed(p, ALICE, [msg('c1'), msg('c1'), msg('c2')]);
    await p.mgr.enable(ALICE, PASS);
    // logout → sign in again with the same account: nothing is lost, nothing is duplicated
    const r = await p.mgr.onSignedIn(ALICE);
    assert.equal(r.own, 'kept');
    assert.deepEqual(r.foreign, []);
    assert.equal(await p.db.count(), 3);
  });
  it('restores automatically when this phone has no history but its backup key is still in the Keystore', async () => {
    const p = phone();
    const list = [msg('c1', { starred: true }), msg('c2'), msg('c2', { status: 'pending' })];
    await seed(p, ALICE, list);
    await p.db.setUnread('c2', 4);
    const { messages } = await p.mgr.enable(ALICE, PASS);
    assert.equal(messages, 2, 'unsent drafts are not backed up');

    // local database lost (e.g. "clear chats"), Keystore + backup still there
    const fresh = createMessageDb(sqlite());
    const mgr2 = createBackupManager({ fs: p.fs, prefs: p.prefs.prefs, secrets: p.keystore.secrets, data: fresh, now: () => p.clock.t, kdfCost: TINY });
    const r = await mgr2.onSignedIn(ALICE);
    assert.equal(r.own, 'restored');
    assert.equal(r.restoredCount, 2);
    fresh.setOwner(ALICE);
    assert.equal((await fresh.starred()).length, 1);
    assert.deepEqual(await fresh.unreadMap(), { c2: 4 });
  });
  it('after a reinstall (new Keystore) asks for the passphrase, then restores and keeps backing up', async () => {
    const old = phone();
    await seed(old, ALICE, [msg('c1'), msg('c1')]);
    await old.mgr.enable(ALICE, PASS);

    const reinstalled = phone(old.fs); // only the backup folder survived
    const r = await reinstalled.mgr.onSignedIn(ALICE);
    assert.equal(r.own, 'needs_passphrase');
    assert.ok(r.backupAt);
    await assert.rejects(reinstalled.mgr.restore(ALICE, { passphrase: 'wrong passphrase' }), /wrong_passphrase/);
    assert.equal(await reinstalled.mgr.restore(ALICE, { passphrase: PASS }), 2);
    assert.equal(await reinstalled.db.hasHistory(ALICE), true);
    // the key is kept: automatic backups continue without asking again
    assert.equal((await reinstalled.mgr.status(ALICE)).enabled, true);
    reinstalled.clock.t += 2 * 86_400_000;
    assert.equal(await reinstalled.mgr.autoBackupIfDue(ALICE), true);
  });
  it('restoring an older file with its own passphrase keeps the passphrase backup is on with', async () => {
    const p = phone();
    await seed(p, ALICE, [msg('c1')]);
    await p.mgr.enable(ALICE, 'old passphrase');
    const oldFile = p.fs.files.get(backupFileName(ALICE))!;
    await p.mgr.enable(ALICE, PASS); // backup re-enabled later with a new passphrase
    await p.mgr.restore(ALICE, { passphrase: 'old passphrase', bytes: oldFile });
    // the next automatic backup is still sealed with the current passphrase, not the old file's
    await p.mgr.backupNow(ALICE);
    const reinstalled = phone(p.fs);
    await assert.rejects(reinstalled.mgr.restore(ALICE, { passphrase: 'old passphrase' }), /wrong_passphrase/);
    assert.equal(await reinstalled.mgr.restore(ALICE, { passphrase: PASS }), 1);
  });
  it('restoring twice never duplicates messages', async () => {
    const p = phone();
    await seed(p, ALICE, [msg('c1'), msg('c1')]);
    await p.mgr.enable(ALICE, PASS);
    assert.equal(await p.mgr.restore(ALICE), 0);
    assert.equal(await p.db.count(), 2);
  });
});

describe('different account signs in on the same phone', () => {
  it('never restores another account’s backup and schedules it for deletion in 24 hours', async () => {
    const p = phone();
    await seed(p, ALICE, [msg('c1'), msg('c2')]);
    await p.mgr.enable(ALICE, PASS);
    const aliceFile = backupFileName(ALICE);

    const r = await p.mgr.onSignedIn(BOB);
    assert.equal(r.own, 'none');
    assert.deepEqual(r.foreign, [{ file: aliceFile, deleteAt: p.clock.t + FOREIGN_BACKUP_TTL_MS }]);
    assert.equal(await p.db.hasHistory(BOB), false, 'nothing merged into the new account');
    assert.deepEqual(JSON.parse(p.prefs.m.get(PENDING_DELETION_KEY)!), { [aliceFile]: p.clock.t + FOREIGN_BACKUP_TTL_MS });

    // even with the right passphrase, Bob can't restore Alice's file
    const aliceBytes = p.fs.files.get(aliceFile)!;
    await assert.rejects(p.mgr.restore(BOB, { passphrase: PASS, bytes: aliceBytes }), /foreign_backup/);
    assert.equal(await p.db.hasHistory(BOB), false);
  });
  it('"Remove now" deletes it at once (and never touches the signed-in account’s own backup)', async () => {
    const p = phone();
    await seed(p, ALICE, [msg('c1')]);
    await p.mgr.enable(ALICE, PASS);
    p.db.setOwner(BOB);
    await p.db.upsert([msg('c9')]);
    await p.mgr.enable(BOB, 'bobs passphrase');

    const r = await p.mgr.onSignedIn(BOB);
    await p.mgr.removeForeign(BOB, [...r.foreign.map((f) => f.file), backupFileName(BOB)]);
    assert.deepEqual([...p.fs.files.keys()], [backupFileName(BOB)]);
    assert.deepEqual(JSON.parse(p.prefs.m.get(PENDING_DELETION_KEY)!), {});
  });
  it('"Keep for now" keeps the first deadline (asking again never extends it)', async () => {
    const p = phone();
    await seed(p, ALICE, [msg('c1')]);
    await p.mgr.enable(ALICE, PASS);
    const first = (await p.mgr.onSignedIn(BOB)).foreign[0].deleteAt;
    p.clock.t += 10 * 3_600_000;
    const again = await p.mgr.onSignedIn(BOB);
    assert.equal(again.foreign[0].deleteAt, first);
    await p.mgr.scheduleForeignDeletion([backupFileName(ALICE)]);
    assert.equal((await p.mgr.foreignBackups(BOB))[0].deleteAt, first);
  });
  it('the owner signing back in within 24 hours cancels the deletion and gets their backup back', async () => {
    const p = phone();
    await seed(p, ALICE, [msg('c1')]);
    await p.mgr.enable(ALICE, PASS);
    await p.mgr.onSignedIn(BOB);
    p.clock.t += 3_600_000;
    const r = await p.mgr.onSignedIn(ALICE);
    assert.equal(r.own, 'kept');
    assert.deepEqual(JSON.parse(p.prefs.m.get(PENDING_DELETION_KEY)!), {});
    p.clock.t += 2 * FOREIGN_BACKUP_TTL_MS;
    assert.deepEqual(await p.mgr.purgeExpired(), []);
    assert.ok(p.fs.files.has(backupFileName(ALICE)));
  });
});

describe('startup purge', () => {
  it('deletes another account’s backup once its 24 hours are up — not before', async () => {
    const p = phone();
    await seed(p, ALICE, [msg('c1')]);
    await p.mgr.enable(ALICE, PASS);
    await p.mgr.onSignedIn(BOB); // Bob taps "Keep for now" (or ignores the dialog)

    p.clock.t += FOREIGN_BACKUP_TTL_MS - 1;
    assert.deepEqual(await p.mgr.purgeExpired(), [], 'still inside 24 hours');
    assert.ok(p.fs.files.has(backupFileName(ALICE)));

    p.clock.t += 1;
    // the app is relaunched: a new manager over the same files and prefs purges it on startup
    const relaunched = createBackupManager({ fs: p.fs, prefs: p.prefs.prefs, secrets: p.keystore.secrets, data: p.db, now: () => p.clock.t, kdfCost: TINY });
    assert.deepEqual(await relaunched.purgeExpired(), [backupFileName(ALICE)]);
    assert.equal(p.fs.files.has(backupFileName(ALICE)), false);
    assert.deepEqual(JSON.parse(p.prefs.m.get(PENDING_DELETION_KEY)!), {});
  });
  it('forgets schedule entries whose file is already gone', async () => {
    const p = phone();
    await p.prefs.prefs.set(PENDING_DELETION_KEY, JSON.stringify({ [backupFileName(ALICE)]: 1 }));
    assert.deepEqual(await p.mgr.purgeExpired(), []);
    assert.deepEqual(JSON.parse(p.prefs.m.get(PENDING_DELETION_KEY)!), {});
  });
});
