/// <reference types="node" />
/**
 * Chats › Search: filter pills (photos, videos, GIFs, audio, documents, links, polls), the memory
 * fallback, highlighting, and the phone database's `browse` query (SQLite; nothing leaves the phone).
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { Message } from '@/data/types';
import { filterMessages, firstLink, highlightParts, isMessageFilter, KINDS_FOR, matchesFilter, SEARCH_FILTERS } from '@/lib/globalSearch';
import type { SqlDb } from '@/lib/storage/catalog';
import { createMessageDb } from '@/lib/storage/messageDb';

function sqlite(): SqlDb {
  const db = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}

let t = 1_000;
const msg = (over: Partial<Message>): Message => ({ id: `m${t}`, chatId: 'c1', senderId: 'me', kind: 'text', createdAt: t++, ...over });

const text = msg({ text: 'see you at the cafe' });
const link = msg({ text: 'menu: https://cafe.example.com/menu' });
const bareLink = msg({ chatId: 'c2', text: 'check pingup.app today' });
const photo = msg({ kind: 'image', caption: 'cafe view', media: { mimeType: 'image/jpeg' } });
const video = msg({ kind: 'video', media: { mimeType: 'video/mp4' } });
const gif = msg({ kind: 'video', media: { mimeType: 'video/mp4', gif: true } });
const voice = msg({ kind: 'voice', media: { mimeType: 'audio/aac' } });
const song = msg({ kind: 'document', media: { mimeType: 'audio/mpeg', fileName: 'song.mp3' } });
const pdf = msg({ kind: 'document', media: { mimeType: 'application/pdf', fileName: 'Cafe invoice.pdf' } });
const poll = msg({ kind: 'poll', poll: { question: 'Which cafe?', options: [], multi: false } as unknown as Message['poll'] });
const gone = msg({ kind: 'image', deleted: true, media: { mimeType: 'image/jpeg' } });
const sys = msg({ kind: 'system', text: 'cafe group created' });
const ALL = [text, link, bareLink, photo, video, gif, voice, song, pdf, poll, gone, sys];

describe('global search filters', () => {
  it('lists the pills, without the types PingUp has no messages for', () => {
    const keys = SEARCH_FILTERS.map((f) => f.key);
    assert.deepEqual(keys, ['unread', 'photos', 'videos', 'links', 'gifs', 'audio', 'documents', 'polls', 'contacts', 'nonContacts']);
    assert.equal(isMessageFilter('photos'), true);
    assert.equal(isMessageFilter('unread'), false);
    assert.equal(isMessageFilter('nonContacts'), false);
  });

  it('matches each message type to exactly the right pill', () => {
    const pick = (f: Parameters<typeof matchesFilter>[1]) => ALL.filter((m) => matchesFilter(m, f)).map((m) => m.id);
    assert.deepEqual(pick('photos'), [photo.id]);
    assert.deepEqual(pick('videos'), [video.id]);
    assert.deepEqual(pick('gifs'), [gif.id]);
    assert.deepEqual(pick('audio'), [voice.id, song.id]);
    assert.deepEqual(pick('documents'), [pdf.id]);
    assert.deepEqual(pick('polls'), [poll.id]);
    assert.deepEqual(pick('links'), [link.id, bareLink.id]);
    assert.equal(firstLink(link), 'https://cafe.example.com/menu');
  });

  it('memory fallback: term and/or filter, newest first, skips deleted and system rows', () => {
    const all = { c1: ALL.filter((m) => m.chatId === 'c1'), c2: [bareLink] };
    assert.deepEqual(filterMessages(all, { term: 'CAFE' }).map((m) => m.id), [poll.id, pdf.id, photo.id, link.id, text.id]);
    assert.deepEqual(filterMessages(all, { term: 'cafe', filter: 'documents' }).map((m) => m.id), [pdf.id]);
    assert.deepEqual(filterMessages(all, { filter: 'links' }).map((m) => m.id), [bareLink.id, link.id]);
    assert.deepEqual(filterMessages(all, {}), []);
  });

  it('highlights every case-insensitive hit', () => {
    assert.deepEqual(highlightParts('Cafe or cafe', 'CAFE'), [
      { text: 'Cafe', hit: true }, { text: ' or ', hit: false }, { text: 'cafe', hit: true },
    ]);
    assert.deepEqual(highlightParts('nothing', ''), [{ text: 'nothing', hit: false }]);
  });
});

describe('message database browse (on this phone only)', () => {
  it('filters by kind and text, hides deleted rows, keeps accounts apart', async () => {
    const db = createMessageDb(sqlite());
    db.setOwner('u1');
    await db.upsert(ALL);
    const ids = (ms: Message[]) => ms.map((m) => m.id);

    const photos = await db.browse({ kinds: KINDS_FOR.photos });
    assert.deepEqual(ids(photos), [photo.id]); // the deleted photo is left out

    const docs = await db.browse({ term: 'invoice', kinds: KINDS_FOR.documents });
    assert.deepEqual(ids(docs), [pdf.id]);

    const media = await db.browse({ kinds: KINDS_FOR.videos });
    assert.deepEqual(ids(media).sort(), [video.id, gif.id].sort()); // the caller splits GIFs from videos

    const links = (await db.browse({ kinds: KINDS_FOR.links, linksOnly: true })).filter((m) => matchesFilter(m, 'links'));
    assert.deepEqual(ids(links), [bareLink.id, link.id]);

    const other = createMessageDb(sqlite());
    other.setOwner('u2');
    assert.deepEqual(await other.browse({ term: 'cafe' }), []);
  });
});
