/** The phone's message database — the single source of truth for chat history once messages are end-to-end
 *  encrypted (the server only relays ciphertext and forgets it after delivery). */
import type { ChatId, Message, MessageId, MessageKind, UserId } from '@/data/types';
import type { Payload } from '@/lib/e2ee/protocol';
import type { SqlDb, SqlStmt } from './catalog';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS local_messages (
  owner TEXT NOT NULL, chat_id TEXT NOT NULL, id TEXT NOT NULL,
  sender_id TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT,
  starred INTEGER NOT NULL DEFAULT 0, search TEXT, data TEXT NOT NULL, expires_at INTEGER, read_sent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, chat_id, id)
);
CREATE INDEX IF NOT EXISTS local_messages_time ON local_messages(owner, chat_id, created_at);
CREATE INDEX IF NOT EXISTS local_messages_starred ON local_messages(owner, starred);
CREATE TABLE IF NOT EXISTS local_contacts (owner TEXT NOT NULL PRIMARY KEY, data TEXT NOT NULL, synced_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS local_snapshots (owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY (owner, kind));
CREATE TABLE IF NOT EXISTS local_chats (owner TEXT NOT NULL, chat_id TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (owner, chat_id));
CREATE TABLE IF NOT EXISTS relay_seen (owner TEXT NOT NULL, envelope_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (owner, envelope_id));
CREATE TABLE IF NOT EXISTS control_outbox (
  owner TEXT NOT NULL, id TEXT NOT NULL, chat_id TEXT NOT NULL, target TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL, undo TEXT,
  PRIMARY KEY (owner, id)
);
CREATE TABLE IF NOT EXISTS relay_inbox (owner TEXT NOT NULL, envelope_id TEXT NOT NULL, env TEXT NOT NULL, payload TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (owner, envelope_id));
CREATE TABLE IF NOT EXISTS local_extras (owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (owner, kind));
`;

/** Small per-account stores (lib/localExtras.ts) that go into the chat backup. Scheduled messages stay out: the
 *  server holds them, and a restore must never send anything again. */
export const BACKUP_EXTRAS = ['broadcasts', 'stickers', 'stickers.data'] as const;

/** What's stored: the message minus view-only fields. */
export function toStored(m: Message): Message {
  const { dayLabel: _d, local: _l, ...rest } = m;
  return rest;
}
const searchText = (m: Message) => (m.deleted ? null : [m.text, m.caption, m.poll?.question, m.media?.fileName, m.contact?.name, ...(m.contact?.phones.map((p) => p.number) ?? [])].filter(Boolean).join(' ').toLowerCase() || null);

/** Receipts, reactions, edits and deletes waiting to go out (sent once we're online). */
export interface QueuedControl {
  id: string; chatId: ChatId; target: 'chat' | UserId; payload: Payload; createdAt: number;
  /** an edit / delete: the message as it was, to put back if it's refused */
  undo?: Message;
}
/** Who sent an opened envelope, where and when (what applying it later needs). */
export interface InboxItem { env: { id: string; chatId: ChatId; senderId: UserId; createdAt: string; checked?: true; /** the relay message id (a push's `mid`) */ mid?: string }; payload: Payload }

/** Home-screen data cached for offline cold starts (see saveSnapshot). */
export type SnapshotKind = 'me' | 'chats' | 'calls' | 'statuses' | 'sync' | 'call';

/** Visible rows only: a disappearing message past its expiry is never read back, even before the purge runs. */
const LIVE = '(expires_at IS NULL OR expires_at > ?)';

/** Rows written by one statement. */
const BATCH = 50;
const batches = <T>(list: readonly T[]) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));
const rowOf = (o: string, m: Message, expiresAt: number | null) => [
  o, m.chatId, m.id, m.senderId, m.createdAt, m.status ?? null, m.starred ? 1 : 0, searchText(m), JSON.stringify(toStored(m)), expiresAt,
];
const insertRows = (n: number, readSent: 0 | 1 = 0) =>
  `INSERT INTO local_messages (owner, chat_id, id, sender_id, created_at, status, starred, search, data, expires_at, read_sent) VALUES ${Array(n).fill(`(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${readSent})`).join(', ')}`;
const likeTerm = (term: string) => `%${term.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Migration 4: received messages whose read receipt was handled (upsert never touches this column). Rows from before
 *  it count as handled, except each chat's newest unread ones. */
const ADD_READ_SENT = `
BEGIN;
ALTER TABLE local_messages ADD COLUMN read_sent INTEGER NOT NULL DEFAULT 0;
UPDATE local_messages SET read_sent = 1 WHERE rowid NOT IN (
  SELECT m.r FROM (
    SELECT rowid AS r, owner, chat_id, ROW_NUMBER() OVER (PARTITION BY owner, chat_id ORDER BY created_at DESC) AS n
    FROM local_messages WHERE sender_id NOT IN ('me', 'system')
  ) m JOIN local_chats c ON c.owner = m.owner AND c.chat_id = m.chat_id AND m.n <= c.unread
);
COMMIT;`;

export function createMessageDb(db: SqlDb, clock: () => number = Date.now) {
  let owner: string | undefined;
  let ready: Promise<void> | undefined;
  let resolveOwner!: () => void;
  const ownerSet = new Promise<void>((r) => { resolveOwner = r; });
  const init = () => (ready ??= (async () => {
    await db.execAsync(SCHEMA);
    // migration 2 (disappearing messages): installs from before it get the nullable expires_at column
    const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(local_messages)', []);
    if (!cols.some((c) => c.name === 'expires_at')) {
      await db.execAsync('ALTER TABLE local_messages ADD COLUMN expires_at INTEGER');
    }
    await db.execAsync('CREATE INDEX IF NOT EXISTS local_messages_expiry ON local_messages(owner, expires_at) WHERE expires_at IS NOT NULL');
    // migration 3 (Chat lock): installs from before it get local_chats.locked (0 = not locked)
    const chatCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(local_chats)', []);
    if (!chatCols.some((c) => c.name === 'locked')) {
      await db.execAsync('ALTER TABLE local_chats ADD COLUMN locked INTEGER NOT NULL DEFAULT 0');
    }
    if (!cols.some((c) => c.name === 'read_sent')) {
      await db.execAsync(ADD_READ_SENT).catch(async (e) => {
        await db.execAsync('ROLLBACK').catch(() => {});
        throw e;
      });
    }
    await db.execAsync('CREATE INDEX IF NOT EXISTS local_messages_unread ON local_messages(owner, chat_id) WHERE read_sent = 0');
    const outCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(control_outbox)', []);
    if (!outCols.some((c) => c.name === 'undo')) await db.execAsync('ALTER TABLE control_outbox ADD COLUMN undo TEXT');
  })());
  /** writes made before sign-in finished wait for the owner instead of being lost */
  const go = async () => {
    await init();
    await ownerSet;
    return owner!;
  };
  const parse = (rows: { data: string }[]) => rows.map((r) => JSON.parse(r.data) as Message);
  const batch = async (stmts: SqlStmt[]) => {
    if (db.batch) return db.batch(stmts);
    for (const s of stmts) await db.runAsync(s.sql, s.params);
  };

  return {
    setOwner(id: string) {
      owner = id;
      resolveOwner();
    },
    get owner() { return owner; },

    async upsert(list: Message[]) {
      const o = await go();
      const save = (part: readonly Message[]) => db.runAsync(
        `${insertRows(part.length)}
         ON CONFLICT(owner, chat_id, id) DO UPDATE SET sender_id = excluded.sender_id, created_at = excluded.created_at, status = excluded.status,
           starred = excluded.starred, search = excluded.search, data = excluded.data, expires_at = excluded.expires_at`,
        part.flatMap((m) => rowOf(o, m, m.expiresAt ?? null)),
      );
      for (const part of batches(list)) {
        try {
          await save(part);
        } catch (e) {
          if (part.length === 1) throw e;
          // one bad row must not lose the ones before it: save them one by one
          for (const m of part) await save([m]);
        }
      }
    },
    /** My copies of one broadcast send in these chats. */
    async broadcastCopies(sendId: string, chatIds: ChatId[]): Promise<Message[]> {
      const o = await go();
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(sendId)) return [];
      const out: Message[] = [];
      for (const part of batches([...new Set(chatIds)])) {
        const rows = await db.getAllAsync<{ data: string }>(
          `SELECT data FROM local_messages WHERE owner = ? AND sender_id = 'me' AND chat_id IN (${part.map(() => '?').join(', ')}) AND data LIKE ? ESCAPE '\\'`,
          [o, ...part, `%"broadcastId":"${sendId.replace(/_/g, '\\_')}"%`],
        );
        out.push(...parse(rows).filter((m) => m.broadcastId === sendId));
      }
      return out;
    },
    async get(chatId: ChatId, id: MessageId): Promise<Message | null> {
      const o = await go();
      const r = await db.getFirstAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND id = ? AND ${LIVE}`, [o, chatId, id, clock()]);
      return r ? (JSON.parse(r.data) as Message) : null;
    },
    /** Newest `limit` messages (before `before`, epoch ms), oldest first. `beforeId`: the message at `before`, so
     *  others sent in the same millisecond aren't skipped. */
    async page(chatId: ChatId, opts: { before?: number; beforeId?: MessageId; limit?: number } = {}): Promise<{ messages: Message[]; hasMore: boolean }> {
      const o = await go();
      const limit = opts.limit ?? 100;
      const rows = await db.getAllAsync<{ data: string }>(
        `SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND ${LIVE} ${opts.before !== undefined ? 'AND (created_at < ? OR (created_at = ? AND id < ?))' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
        opts.before !== undefined ? [o, chatId, clock(), opts.before, opts.before, opts.beforeId ?? '', limit + 1] : [o, chatId, clock(), limit + 1],
      );
      return { messages: parse(rows.slice(0, limit)).reverse(), hasMore: rows.length > limit };
    },
    /** Received messages whose read receipt hasn't been handled yet, newest first. */
    async withoutReadReceipt(chatId: ChatId, limit = 500): Promise<{ id: MessageId; senderId: UserId }[]> {
      const o = await go();
      return db.getAllAsync<{ id: MessageId; senderId: UserId }>(
        `SELECT id, sender_id AS senderId FROM local_messages WHERE owner = ? AND chat_id = ? AND read_sent = 0 AND sender_id NOT IN ('me', 'system') AND json_extract(data, '$.deleted') IS NOT 1 AND ${LIVE} ORDER BY created_at DESC LIMIT ?`,
        [o, chatId, clock(), limit],
      );
    },
    /** received messages of a chat not read yet */
    async unreadLeft(chatId: ChatId): Promise<number> {
      const o = await go();
      const r = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM local_messages WHERE owner = ? AND chat_id = ? AND read_sent = 0 AND sender_id NOT IN ('me', 'system') AND ${LIVE}`, [o, chatId, clock()]);
      return r?.n ?? 0;
    },
    /** My newest messages of a group that some, but not yet all, have received or read. */
    async withReceipts(chatId: ChatId, limit = 100): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND sender_id = 'me' AND status IN ('sent', 'delivered') AND json_extract(data, '$.receipts') IS NOT NULL AND ${LIVE} ORDER BY created_at DESC LIMIT ?`, [o, chatId, clock(), limit]));
    },
    async setReadReceiptSent(chatId: ChatId, ids: MessageId[]) {
      const o = await go();
      for (const part of batches(ids)) await db.runAsync(`UPDATE local_messages SET read_sent = 1 WHERE owner = ? AND chat_id = ? AND id IN (${part.map(() => '?').join(', ')})`, [o, chatId, ...part]);
    },
    async countSince(chatId: ChatId, from: number): Promise<number> {
      const o = await go();
      const r = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM local_messages WHERE owner = ? AND chat_id = ? AND ${LIVE} AND created_at >= ?`, [o, chatId, clock(), from]);
      return r?.n ?? 0;
    },
    /** Everything from `from` (epoch ms) to the newest message, oldest first. */
    async since(chatId: ChatId, from: number): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND ${LIVE} AND created_at >= ? ORDER BY created_at, id`, [o, chatId, clock(), from]));
    },
    /** Search inside one chat: its whole history on this phone, newest first. */
    async searchChat(chatId: ChatId, term: string, limit = 200): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND ${LIVE} AND search LIKE ? ESCAPE '\\' ORDER BY created_at DESC, id DESC LIMIT ?`, [o, chatId, clock(), likeTerm(term), limit]));
    },
    /** Every photo, video, voice note and file of a chat, plus texts that may hold a link (the caller checks). */
    async chatMedia(chatId: ChatId): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(
        `SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND ${LIVE} AND json_extract(data, '$.deleted') IS NOT 1
           AND (json_extract(data, '$.media') IS NOT NULL OR search LIKE '%http%' OR search LIKE '%www.%') ORDER BY created_at DESC, id DESC`,
        [o, chatId, clock()],
      ));
    },
    /** The latest message of every chat (chat list previews; notices don't count). */
    async latestPerChat(): Promise<Message[]> {
      const o = await go();
      const rows = await db.getAllAsync<{ data: string | null }>(
        // newest message still here, per chat, read backwards on the time index (no scan of every row)
        `SELECT (SELECT data FROM local_messages x WHERE x.owner = c.owner AND x.chat_id = c.chat_id AND x.sender_id != 'system' AND ${LIVE} ORDER BY x.created_at DESC, x.id DESC LIMIT 1) AS data
           FROM (SELECT DISTINCT owner, chat_id FROM local_messages WHERE owner = ?) c`,
        [clock(), o],
      );
      return parse(rows.filter((r): r is { data: string } => !!r.data));
    },
    /** My messages that never went out (the offline queue survives restarts). */
    async pendingOutbox(): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND sender_id = 'me' AND status = 'pending' AND ${LIVE} ORDER BY created_at`, [o, clock()]));
    },
    /** Disappearing messages: delete every expired row of this account. Returns what went, so the caller can delete
     *  the media files and refresh chat previews. Starred messages go too; kept ones have no expiry. */
    async purgeExpired(): Promise<{ chatId: ChatId; id: MessageId; clientId?: string; hadMedia: boolean; unread: boolean }[]> {
      const o = await go();
      const t = clock();
      const rows = await db.getAllAsync<{ chat_id: string; id: string; sender_id: string; read_sent: number; data: string }>('SELECT chat_id, id, sender_id, read_sent, data FROM local_messages WHERE owner = ? AND expires_at IS NOT NULL AND expires_at <= ?', [o, t]);
      if (!rows.length) return [];
      await db.runAsync('DELETE FROM local_messages WHERE owner = ? AND expires_at IS NOT NULL AND expires_at <= ?', [o, t]);
      return rows.map((r) => {
        const m = JSON.parse(r.data) as Message;
        return { chatId: r.chat_id, id: r.id, clientId: m.clientId, hadMedia: !!m.media, unread: !r.read_sent && r.sender_id !== 'me' && r.sender_id !== 'system' };
      });
    },
    /** the soonest expiry still ahead (schedules the next purge) */
    async nextExpiry(): Promise<number | undefined> {
      const o = await go();
      const r = await db.getFirstAsync<{ t: number | null }>('SELECT MIN(expires_at) AS t FROM local_messages WHERE owner = ? AND expires_at > ?', [o, clock()]);
      return r?.t ?? undefined;
    },
    async remove(chatId: ChatId, ids: MessageId[]) {
      const o = await go();
      for (const part of batches(ids)) await db.runAsync(`DELETE FROM local_messages WHERE owner = ? AND chat_id = ? AND id IN (${part.map(() => '?').join(', ')})`, [o, chatId, ...part]);
    },
    async clearChat(chatId: ChatId, keepStarred: boolean) {
      const o = await go();
      await db.runAsync(`DELETE FROM local_messages WHERE owner = ? AND chat_id = ? ${keepStarred ? 'AND starred = 0' : ''}`, [o, chatId]);
    },
    async search(term: string, limit = 50): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND ${LIVE} AND search LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?`, [o, clock(), likeTerm(term), limit]));
    },
    /** Global search with a type filter (Chats › Search pills): optional text match plus the message kinds that
     *  filter can be. Newest first. `linksOnly` keeps rows whose text looks like it has a URL. */
    async browse(opts: { term?: string; kinds?: MessageKind[]; linksOnly?: boolean; limit?: number }): Promise<Message[]> {
      const o = await go();
      const where = ['owner = ?', LIVE];
      const args: (string | number)[] = [o, clock()];
      const term = opts.term?.trim();
      if (term) {
        where.push("search LIKE ? ESCAPE '\\'");
        args.push(likeTerm(term));
      }
      if (opts.kinds?.length) {
        where.push(`json_extract(data, '$.kind') IN (${opts.kinds.map(() => '?').join(', ')})`);
        args.push(...opts.kinds);
      }
      if (opts.linksOnly) where.push("search LIKE '%.%'"); // coarse; the caller's link regex decides
      args.push(opts.limit ?? 200);
      return parse(await db.getAllAsync<{ data: string }>(
        `SELECT data FROM local_messages WHERE ${where.map((w) => `(${w})`).join(' AND ')} AND json_extract(data, '$.deleted') IS NOT 1 ORDER BY created_at DESC LIMIT ?`,
        args,
      ));
    },
    /** the last contact sync (names + numbers from my phonebook, matched users) — never leaves the phone */
    async saveContacts(data: string, syncedAt: number) {
      const o = await go();
      await db.runAsync('INSERT INTO local_contacts (owner, data, synced_at) VALUES (?, ?, ?) ON CONFLICT (owner) DO UPDATE SET data = excluded.data, synced_at = excluded.synced_at', [o, data, syncedAt]);
    },
    async loadContacts(): Promise<{ data: string; syncedAt: number } | null> {
      const o = await go();
      const r = await db.getFirstAsync<{ data: string; synced_at: number }>('SELECT data, synced_at FROM local_contacts WHERE owner = ?', [o]);
      return r ? { data: r.data, syncedAt: r.synced_at } : null;
    },
    /** The last server answer for a home screen (chat list, call log, status feed, my profile), so a cold start
     *  without network still opens on this phone's data. Overwritten on every refresh. */
    async saveSnapshot(kind: SnapshotKind, data: string) {
      const o = await go();
      await db.runAsync('INSERT INTO local_snapshots (owner, kind, data, saved_at) VALUES (?, ?, ?, ?) ON CONFLICT (owner, kind) DO UPDATE SET data = excluded.data, saved_at = excluded.saved_at', [o, kind, data, clock()]);
    },
    async loadSnapshot(kind: SnapshotKind): Promise<{ data: string; savedAt: number } | null> {
      const o = await go();
      const r = await db.getFirstAsync<{ data: string; saved_at: number }>('SELECT data, saved_at FROM local_snapshots WHERE owner = ? AND kind = ?', [o, kind]);
      return r ? { data: r.data, savedAt: r.saved_at } : null;
    },
    async clearContacts() {
      const o = await go();
      await db.runAsync('DELETE FROM local_contacts WHERE owner = ?', [o]);
    },
    async starred(): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND starred = 1 AND ${LIVE} ORDER BY created_at DESC`, [o, clock()]));
    },
    async kept(chatId: ChatId): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND json_extract(data, '$.kept') IS NOT NULL AND ${LIVE} ORDER BY created_at DESC`, [o, chatId, clock()]));
    },
    async count(chatId?: ChatId): Promise<number> {
      const o = await go();
      const r = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM local_messages WHERE owner = ? AND ${LIVE} ${chatId ? 'AND chat_id = ?' : ''}`, chatId ? [o, clock(), chatId] : [o, clock()]);
      return r?.n ?? 0;
    },

    /* unread counts */
    async setUnread(chatId: ChatId, unread: number) {
      const o = await go();
      await db.runAsync('INSERT INTO local_chats (owner, chat_id, unread) VALUES (?, ?, ?) ON CONFLICT(owner, chat_id) DO UPDATE SET unread = excluded.unread', [o, chatId, unread]);
    },
    /** one more unread in a chat that isn't in the list yet (its row appears with the right count) */
    async addUnread(chatId: ChatId) {
      const o = await go();
      await db.runAsync('INSERT INTO local_chats (owner, chat_id, unread) VALUES (?, ?, 1) ON CONFLICT(owner, chat_id) DO UPDATE SET unread = unread + 1', [o, chatId]);
    },
    async unreadMap(): Promise<Record<ChatId, number>> {
      const o = await go();
      const rows = await db.getAllAsync<{ chat_id: string; unread: number }>('SELECT chat_id, unread FROM local_chats WHERE owner = ?', [o]);
      return Object.fromEntries(rows.map((r) => [r.chat_id, r.unread]));
    },

    /* Chat lock: hidden behind "Locked chats" on this phone, per account (never sent to the server) */
    async setLocked(chatId: ChatId, locked: boolean) {
      const o = await go();
      await db.runAsync('INSERT INTO local_chats (owner, chat_id, locked) VALUES (?, ?, ?) ON CONFLICT(owner, chat_id) DO UPDATE SET locked = excluded.locked', [o, chatId, locked ? 1 : 0]);
    },
    async lockedChats(): Promise<ChatId[]> {
      const o = await go();
      const rows = await db.getAllAsync<{ chat_id: string }>('SELECT chat_id FROM local_chats WHERE owner = ? AND locked = 1', [o]);
      return rows.map((r) => r.chat_id);
    },

    /* relay envelopes already processed (a re-delivered envelope is just ACKed again) */
    async isSeen(envelopeId: string) {
      const o = await go();
      return !!(await db.getFirstAsync('SELECT 1 AS x FROM relay_seen WHERE owner = ? AND envelope_id = ?', [o, envelopeId]));
    },
    async markSeen(envelopeId: string, at = Date.now()) {
      const o = await go();
      await db.runAsync('INSERT OR IGNORE INTO relay_seen (owner, envelope_id, at) VALUES (?, ?, ?)', [o, envelopeId, at]);
    },
    /** An envelope was opened: its content, "seen" and the new encryption state (`state`) are saved together. Its
     *  content waits in the inbox until it is applied, so a crash in between loses nothing. */
    async receive(envelopeId: string, item: InboxItem | null, state: SqlStmt[]) {
      const o = await go();
      const t = clock();
      await batch([
        ...(item ? [{ sql: 'INSERT OR REPLACE INTO relay_inbox (owner, envelope_id, env, payload, at) VALUES (?, ?, ?, ?, ?)', params: [o, envelopeId, JSON.stringify(item.env), JSON.stringify(item.payload), t] }] : []),
        { sql: 'INSERT OR IGNORE INTO relay_seen (owner, envelope_id, at) VALUES (?, ?, ?)', params: [o, envelopeId, t] },
        ...state,
      ]);
    },
    async inbox(): Promise<(InboxItem & { at: number })[]> {
      const o = await go();
      const rows = await db.getAllAsync<{ env: string; payload: string; at: number }>('SELECT env, payload, at FROM relay_inbox WHERE owner = ? ORDER BY at, rowid', [o]);
      return rows.map((r) => ({ env: JSON.parse(r.env) as InboxItem['env'], payload: JSON.parse(r.payload) as Payload, at: r.at }));
    },
    async inboxDone(envelopeId: string) {
      const o = await go();
      await db.runAsync('DELETE FROM relay_inbox WHERE owner = ? AND envelope_id = ?', [o, envelopeId]);
    },
    async pruneSeen(olderThan: number) {
      const o = await go();
      await db.runAsync('DELETE FROM relay_seen WHERE owner = ? AND at < ?', [o, olderThan]);
    },

    /* encrypted chat backup (lib/backup): explicit owner, so a backup is never mixed across accounts */
    async hasHistory(forOwner: string): Promise<boolean> {
      await init();
      return !!(await db.getFirstAsync("SELECT 1 AS x FROM local_messages WHERE owner = ? AND json_extract(data, '$.kind') IS NOT 'system' LIMIT 1", [forOwner]));
    },
    /** Everything to back up for one account. Unsent (pending) messages stay out: a restore never re-sends old
     *  drafts. Expired disappearing messages stay out too (they're gone; a backup must not keep them). */
    async exportOwner(forOwner: string): Promise<{ messages: Message[]; unread: Record<ChatId, number>; locked: ChatId[]; extras: Record<string, string> }> {
      await init();
      const rows = await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND (status IS NULL OR status != 'pending') AND ${LIVE} ORDER BY created_at`, [forOwner, clock()]);
      const unread = await db.getAllAsync<{ chat_id: string; unread: number }>('SELECT chat_id, unread FROM local_chats WHERE owner = ?', [forOwner]);
      const locked = await db.getAllAsync<{ chat_id: string }>('SELECT chat_id FROM local_chats WHERE owner = ? AND locked = 1', [forOwner]);
      const extras = await db.getAllAsync<{ kind: string; data: string }>(`SELECT kind, data FROM local_extras WHERE owner = ? AND kind IN (${BACKUP_EXTRAS.map(() => '?').join(', ')})`, [forOwner, ...BACKUP_EXTRAS]);
      return { messages: parse(rows), unread: Object.fromEntries(unread.map((r) => [r.chat_id, r.unread])), locked: locked.map((r) => r.chat_id), extras: Object.fromEntries(extras.map((r) => [r.kind, r.data])) };
    },
    /** Restore: adds what's missing, never overwrites a message already on this phone. Returns how many were added. */
    async importOwner(forOwner: string, data: { messages: Message[]; unread: Record<ChatId, number>; locked?: ChatId[]; extras?: Record<string, string> }): Promise<number> {
      await init();
      let added = 0;
      const good = data.messages.filter((m) =>
        m && typeof m.id === 'string' && typeof m.chatId === 'string' && typeof m.createdAt === 'number' &&
        !(typeof m.expiresAt === 'number' && m.expiresAt <= clock())); // disappeared since the backup was made
      for (const part of batches(good)) {
        const r = await db.runAsync(
          // restored history counts as read: opening the chat must not send receipts for it again
          `${insertRows(part.length, 1)} ON CONFLICT(owner, chat_id, id) DO NOTHING`,
          part.flatMap((m) => rowOf(forOwner, m, typeof m.expiresAt === 'number' ? m.expiresAt : null)),
        );
        added += r.changes;
      }
      for (const [chatId, n] of Object.entries(data.unread ?? {})) {
        if (typeof n === 'number') await db.runAsync('INSERT INTO local_chats (owner, chat_id, unread) VALUES (?, ?, ?) ON CONFLICT(owner, chat_id) DO NOTHING', [forOwner, chatId, n]);
      }
      // a chat locked in the backup stays locked after restore (a restore never unlocks anything)
      for (const chatId of Array.isArray(data.locked) ? data.locked : []) {
        if (typeof chatId === 'string' && chatId) await db.runAsync('INSERT INTO local_chats (owner, chat_id, locked) VALUES (?, ?, 1) ON CONFLICT(owner, chat_id) DO UPDATE SET locked = 1', [forOwner, chatId]);
      }
      // broadcast lists and sticker packs: only where this phone has none yet (never overwritten)
      for (const kind of BACKUP_EXTRAS) {
        const v = data.extras?.[kind];
        if (typeof v === 'string' && v.length < 8_000_000) await db.runAsync('INSERT INTO local_extras (owner, kind, data) VALUES (?, ?, ?) ON CONFLICT(owner, kind) DO NOTHING', [forOwner, kind, v]);
      }
      return added;
    },

    /* small per-account stores (lib/localExtras.ts) */
    async getExtra(kind: string): Promise<string | null> {
      const o = await go();
      return (await db.getFirstAsync<{ data: string }>('SELECT data FROM local_extras WHERE owner = ? AND kind = ?', [o, kind]))?.data ?? null;
    },
    async setExtra(kind: string, data: string | null) {
      const o = await go();
      if (data === null) await db.runAsync('DELETE FROM local_extras WHERE owner = ? AND kind = ?', [o, kind]);
      else await db.runAsync('INSERT INTO local_extras (owner, kind, data) VALUES (?, ?, ?) ON CONFLICT(owner, kind) DO UPDATE SET data = excluded.data', [o, kind, data]);
    },

    /* control outbox */
    async queueControl(c: QueuedControl) {
      const o = await go();
      await db.runAsync('INSERT OR REPLACE INTO control_outbox (owner, id, chat_id, target, payload, created_at, undo) VALUES (?, ?, ?, ?, ?, ?, ?)', [o, c.id, c.chatId, c.target, JSON.stringify(c.payload), c.createdAt, c.undo ? JSON.stringify(toStored(c.undo)) : null]);
    },
    async controls(): Promise<QueuedControl[]> {
      const o = await go();
      const rows = await db.getAllAsync<{ id: string; chat_id: string; target: string; payload: string; created_at: number; undo: string | null }>('SELECT * FROM control_outbox WHERE owner = ? ORDER BY created_at, rowid', [o]);
      return rows.map((r) => ({ id: r.id, chatId: r.chat_id, target: r.target, payload: JSON.parse(r.payload) as Payload, createdAt: r.created_at, undo: r.undo ? (JSON.parse(r.undo) as Message) : undefined }));
    },
    async dropControl(id: string) {
      const o = await go();
      await db.runAsync('DELETE FROM control_outbox WHERE owner = ? AND id = ?', [o, id]);
    },
  };
}
export type MessageDb = ReturnType<typeof createMessageDb>;
