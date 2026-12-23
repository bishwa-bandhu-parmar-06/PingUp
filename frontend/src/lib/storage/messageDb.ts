/** The phone's message database — the single source of truth for chat history once messages are end-to-end
 *  encrypted (the server only relays ciphertext and forgets it after delivery). */
import type { ChatId, Message, MessageId, MessageKind, UserId } from '@/data/types';
import type { Payload } from '@/lib/e2ee/protocol';
import type { SqlDb } from './catalog';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS local_messages (
  owner TEXT NOT NULL, chat_id TEXT NOT NULL, id TEXT NOT NULL,
  sender_id TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT,
  starred INTEGER NOT NULL DEFAULT 0, search TEXT, data TEXT NOT NULL, expires_at INTEGER,
  PRIMARY KEY (owner, chat_id, id)
);
CREATE INDEX IF NOT EXISTS local_messages_time ON local_messages(owner, chat_id, created_at);
CREATE INDEX IF NOT EXISTS local_messages_starred ON local_messages(owner, starred);
CREATE TABLE IF NOT EXISTS local_contacts (owner TEXT NOT NULL PRIMARY KEY, data TEXT NOT NULL, synced_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS local_snapshots (owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY (owner, kind));
CREATE TABLE IF NOT EXISTS local_chats (owner TEXT NOT NULL, chat_id TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (owner, chat_id));
CREATE TABLE IF NOT EXISTS relay_seen (owner TEXT NOT NULL, envelope_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (owner, envelope_id));
CREATE TABLE IF NOT EXISTS control_outbox (
  owner TEXT NOT NULL, id TEXT NOT NULL, chat_id TEXT NOT NULL, target TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);
`;

/** What's stored: the message minus view-only fields. */
export function toStored(m: Message): Message {
  const { dayLabel: _d, local: _l, ...rest } = m;
  return rest;
}
const searchText = (m: Message) => (m.deleted ? null : [m.text, m.caption, m.poll?.question, m.media?.fileName].filter(Boolean).join(' ').toLowerCase() || null);

/** Receipts, reactions, edits and deletes waiting to go out (sent once we're online). */
export interface QueuedControl { id: string; chatId: ChatId; target: 'chat' | UserId; payload: Payload; createdAt: number }

/** Home-screen data cached for offline cold starts (see saveSnapshot). */
export type SnapshotKind = 'me' | 'chats' | 'calls' | 'statuses';

/** Visible rows only: a disappearing message past its expiry is never read back, even before the purge runs. */
const LIVE = '(expires_at IS NULL OR expires_at > ?)';

/** Rows written by one statement. */
const BATCH = 50;
const batches = <T>(list: readonly T[]) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));
const rowOf = (o: string, m: Message, expiresAt: number | null) => [
  o, m.chatId, m.id, m.senderId, m.createdAt, m.status ?? null, m.starred ? 1 : 0, searchText(m), JSON.stringify(toStored(m)), expiresAt,
];
const insertRows = (n: number) =>
  `INSERT INTO local_messages (owner, chat_id, id, sender_id, created_at, status, starred, search, data, expires_at) VALUES ${Array(n).fill('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`;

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
  })());
  /** writes made before sign-in finished wait for the owner instead of being lost */
  const go = async () => {
    await init();
    await ownerSet;
    return owner!;
  };
  const parse = (rows: { data: string }[]) => rows.map((r) => JSON.parse(r.data) as Message);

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
    async get(chatId: ChatId, id: MessageId): Promise<Message | null> {
      const o = await go();
      const r = await db.getFirstAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND id = ? AND ${LIVE}`, [o, chatId, id, clock()]);
      return r ? (JSON.parse(r.data) as Message) : null;
    },
    /** Newest `limit` messages (before `before`, epoch ms), oldest first. */
    async page(chatId: ChatId, opts: { before?: number; limit?: number } = {}): Promise<{ messages: Message[]; hasMore: boolean }> {
      const o = await go();
      const limit = opts.limit ?? 100;
      const rows = await db.getAllAsync<{ data: string }>(
        `SELECT data FROM local_messages WHERE owner = ? AND chat_id = ? AND ${LIVE} ${opts.before !== undefined ? 'AND created_at < ?' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
        opts.before !== undefined ? [o, chatId, clock(), opts.before, limit + 1] : [o, chatId, clock(), limit + 1],
      );
      return { messages: parse(rows.slice(0, limit)).reverse(), hasMore: rows.length > limit };
    },
    /** The latest message of every chat (chat list previews). */
    async latestPerChat(): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(
        // the preview falls back to the newest message that hasn't disappeared
        `SELECT data FROM local_messages m WHERE owner = ? AND ${LIVE} AND created_at = (SELECT MAX(created_at) FROM local_messages x WHERE x.owner = m.owner AND x.chat_id = m.chat_id AND (x.expires_at IS NULL OR x.expires_at > ?)) GROUP BY chat_id`,
        [o, clock(), clock()],
      ));
    },
    /** My messages that never went out (the offline queue survives restarts). */
    async pendingOutbox(): Promise<Message[]> {
      const o = await go();
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND sender_id = 'me' AND status = 'pending' AND ${LIVE} ORDER BY created_at`, [o, clock()]));
    },
    /** Disappearing messages: delete every expired row of this account. Returns what went, so the caller can delete
     *  the media files and refresh chat previews. Starred messages go too (no "keep"). */
    async purgeExpired(): Promise<{ chatId: ChatId; id: MessageId; clientId?: string; hadMedia: boolean }[]> {
      const o = await go();
      const t = clock();
      const rows = await db.getAllAsync<{ chat_id: string; id: string; data: string }>('SELECT chat_id, id, data FROM local_messages WHERE owner = ? AND expires_at IS NOT NULL AND expires_at <= ?', [o, t]);
      if (!rows.length) return [];
      await db.runAsync('DELETE FROM local_messages WHERE owner = ? AND expires_at IS NOT NULL AND expires_at <= ?', [o, t]);
      return rows.map((r) => {
        const m = JSON.parse(r.data) as Message;
        return { chatId: r.chat_id, id: r.id, clientId: m.clientId, hadMedia: !!m.media };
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
      const t = `%${term.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      return parse(await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND ${LIVE} AND search LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?`, [o, clock(), t, limit]));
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
        args.push(`%${term.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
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
    async exportOwner(forOwner: string): Promise<{ messages: Message[]; unread: Record<ChatId, number>; locked: ChatId[] }> {
      await init();
      const rows = await db.getAllAsync<{ data: string }>(`SELECT data FROM local_messages WHERE owner = ? AND (status IS NULL OR status != 'pending') AND ${LIVE} ORDER BY created_at`, [forOwner, clock()]);
      const unread = await db.getAllAsync<{ chat_id: string; unread: number }>('SELECT chat_id, unread FROM local_chats WHERE owner = ?', [forOwner]);
      const locked = await db.getAllAsync<{ chat_id: string }>('SELECT chat_id FROM local_chats WHERE owner = ? AND locked = 1', [forOwner]);
      return { messages: parse(rows), unread: Object.fromEntries(unread.map((r) => [r.chat_id, r.unread])), locked: locked.map((r) => r.chat_id) };
    },
    /** Restore: adds what's missing, never overwrites a message already on this phone. Returns how many were added. */
    async importOwner(forOwner: string, data: { messages: Message[]; unread: Record<ChatId, number>; locked?: ChatId[] }): Promise<number> {
      await init();
      let added = 0;
      const good = data.messages.filter((m) =>
        m && typeof m.id === 'string' && typeof m.chatId === 'string' && typeof m.createdAt === 'number' &&
        !(typeof m.expiresAt === 'number' && m.expiresAt <= clock())); // disappeared since the backup was made
      for (const part of batches(good)) {
        const r = await db.runAsync(
          `${insertRows(part.length)} ON CONFLICT(owner, chat_id, id) DO NOTHING`,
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
      return added;
    },

    /* control outbox */
    async queueControl(c: QueuedControl) {
      const o = await go();
      await db.runAsync('INSERT OR REPLACE INTO control_outbox (owner, id, chat_id, target, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)', [o, c.id, c.chatId, c.target, JSON.stringify(c.payload), c.createdAt]);
    },
    async controls(): Promise<QueuedControl[]> {
      const o = await go();
      const rows = await db.getAllAsync<{ id: string; chat_id: string; target: string; payload: string; created_at: number }>('SELECT * FROM control_outbox WHERE owner = ? ORDER BY created_at', [o]);
      return rows.map((r) => ({ id: r.id, chatId: r.chat_id, target: r.target, payload: JSON.parse(r.payload) as Payload, createdAt: r.created_at }));
    },
    async dropControl(id: string) {
      const o = await go();
      await db.runAsync('DELETE FROM control_outbox WHERE owner = ? AND id = ?', [o, id]);
    },
  };
}
export type MessageDb = ReturnType<typeof createMessageDb>;
