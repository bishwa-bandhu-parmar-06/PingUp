import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPreview, cleanPreview, firstUrl, parsePage, safeUrl, type FetchLike } from '../src/lib/linkPreview';
import { autoAcceptable, isMessageRequest, requestChats } from '../src/lib/messageRequests';
import { membersChanged, parseScheduled, quickTimes, reconcile, scheduleTimeProblem, type ScheduledDTO, type ScheduledItem } from '../src/lib/scheduledMessages';
import { canAdd, cleanPackName, fitsBackup, headOfB64, packFileName, parsePackFile, sniffMime, type StickerPack } from '../src/lib/stickers';
import { deliverySummary, listNameOf, membersProblem, parseBroadcasts, splitReach } from '../src/lib/broadcasts';

const WEBP = Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ', 'latin1').toString('base64');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');

describe('link previews: which links may be fetched', () => {
  it('only https to public-looking names on the default port', () => {
    assert.ok(safeUrl('https://example.org/a?b=1'));
    assert.ok(safeUrl('https://news.bbc.co.uk:443/x'));
    for (const bad of [
      'http://example.org', 'ftp://example.org', 'https://user:pw@example.org', 'https://example.org:8443/',
      'https://127.0.0.1/', 'https://10.0.0.5/', 'https://192.168.1.1/', 'https://2130706433/', 'https://0x7f.0.0.1/', 'https://127.1/',
      'https://[::1]/', 'https://[fe80::1]/', 'https://localhost/', 'https://printer.local/', 'https://nas.lan/', 'https://router.home.arpa/',
      'https://intranet/', 'https://svc.internal/', 'https://x.onion/', 'javascript:alert(1)', 'not a url',
    ]) assert.equal(safeUrl(bad), null, bad);
  });
  it('finds the first link and drops trailing punctuation', () => {
    assert.equal(firstUrl('see https://example.org/page.'), 'https://example.org/page');
    assert.equal(firstUrl('(https://example.org/x)'), 'https://example.org/x');
    assert.equal(firstUrl('https://en.wikipedia.org/wiki/Heat_(film) nice'), 'https://en.wikipedia.org/wiki/Heat_(film)');
    assert.equal(firstUrl('no links here'), null);
  });
});

describe('link previews: reading a page', () => {
  const html = `<html><head><title>Fallback &amp; title</title>
    <meta property="og:title" content="The &quot;real&quot; title">
    <meta name="description" content="Plain description">
    <meta property="og:description" content='OG &#8212; description'>
    <meta property="og:site_name" content="Example">
    <meta property="og:image" content="/img/card.jpg">
    <script>var x = '<meta property="og:title" content="evil">';</script></head><body></body></html>`;
  it('takes og: tags, decodes entities, resolves the image, ignores scripts', () => {
    const p = parsePage(html, 'https://example.org/post/1');
    assert.equal(p.title, 'The "real" title');
    assert.equal(p.description, 'OG — description');
    assert.equal(p.siteName, 'Example');
    assert.equal(p.imageUrl, 'https://example.org/img/card.jpg');
  });
  it('falls back to <title> and drops unsafe images', () => {
    const p = parsePage('<title>Only &lt;this&gt;</title><meta property="og:image" content="http://insecure.example/x.png">', 'https://example.org/');
    assert.equal(p.title, 'Only <this>');
    assert.equal(p.imageUrl, undefined);
  });
  it('clips long text and strips bidi / control characters', () => {
    const p = parsePage(`<meta property="og:title" content="${'a'.repeat(500)}"><meta name="description" content="x\u202Ey\u0007z">`, 'https://example.org/');
    assert.equal(Array.from(p.title!).length, 200);
    assert.equal(p.description, 'x y z');
  });
  it('a received card keeps only safe fields', () => {
    assert.equal(cleanPreview({ url: 'http://example.org', title: 'x' }), null);
    assert.equal(cleanPreview({ url: 'https://example.org' }), null); // nothing to show
    const c = cleanPreview({ url: 'https://example.org', title: 'Hi', image: 'data:image/png;base64,AAAA', extra: 1 });
    assert.deepEqual(c, { url: 'https://example.org', title: 'Hi' });
    assert.ok(cleanPreview({ url: 'https://example.org', title: 'Hi', image: 'data:image/jpeg;base64,AAAA' })?.image);
    assert.equal(cleanPreview({ url: 'https://example.org', title: 'Hi', image: `data:image/jpeg;base64,${'A'.repeat(20_000)}` })?.image, undefined);
  });
});

/** a fake fetch serving a little web */
function web(pages: Record<string, { status?: number; type?: string; body?: string; location?: string; length?: number }>): { fetch: FetchLike; asked: string[] } {
  const asked: string[] = [];
  const fetch: FetchLike = async (url) => {
    asked.push(url);
    const p = pages[url] ?? { status: 404 };
    const bytes = new TextEncoder().encode(p.body ?? '');
    let done = false;
    return {
      status: p.status ?? 200,
      headers: { get: (n: string) => (n === 'content-type' ? p.type ?? 'text/html; charset=utf-8' : n === 'location' ? p.location ?? null : n === 'content-length' ? (p.length !== undefined ? String(p.length) : null) : null) },
      body: { getReader: () => ({ read: async () => (done ? { done: true } : ((done = true), { done: false, value: bytes })), cancel: async () => undefined }) },
    };
  };
  return { fetch, asked };
}

describe('link previews: fetching', () => {
  it('follows up to 3 redirects and checks each one', async () => {
    const w = web({
      'https://a.example.org/': { status: 301, location: 'https://b.example.org/' },
      'https://b.example.org/': { status: 302, location: '/page' },
      'https://b.example.org/page': { body: '<meta property="og:title" content="Landed">' },
    });
    const p = await buildPreview('https://a.example.org/', { fetch: w.fetch });
    assert.equal(p?.title, 'Landed');
    assert.equal(p?.url, 'https://a.example.org/');
  });
  it('stops at a redirect to a private address, or after too many hops', async () => {
    const w = web({ 'https://a.example.org/': { status: 302, location: 'https://192.168.0.1/admin' } });
    assert.equal(await buildPreview('https://a.example.org/', { fetch: w.fetch }), null);
    assert.deepEqual(w.asked, ['https://a.example.org/']);
    const loop = web(Object.fromEntries([0, 1, 2, 3, 4].map((i) => [`https://h${i}.example.org/`, { status: 302, location: `https://h${i + 1}.example.org/` }])));
    assert.equal(await buildPreview('https://h0.example.org/', { fetch: loop.fetch }), null);
    assert.equal(loop.asked.length, 4);
  });
  it('ignores non-HTML and oversized images', async () => {
    assert.equal(await buildPreview('https://x.example.org/f.pdf', { fetch: web({ 'https://x.example.org/f.pdf': { type: 'application/pdf', body: '%PDF' } }).fetch }), null);
    let thumbAsked = false;
    const w = web({
      'https://x.example.org/': { body: '<meta property="og:title" content="T"><meta property="og:image" content="https://x.example.org/big.jpg">' },
      'https://x.example.org/big.jpg': { type: 'image/jpeg', length: 50_000_000 },
    });
    const p = await buildPreview('https://x.example.org/', { fetch: w.fetch, thumbnail: async () => { thumbAsked = true; return 'data:image/jpeg;base64,AAAA'; } });
    assert.equal(p?.title, 'T');
    assert.equal(p?.image, undefined);
    assert.equal(thumbAsked, false);
  });
  it('never fetches an unsafe link at all', async () => {
    const w = web({});
    assert.equal(await buildPreview('https://localhost/', { fetch: w.fetch }), null);
    assert.equal(w.asked.length, 0);
  });
});

describe('message requests', () => {
  const chat = (over: object) => ({ id: 'c1', type: 'direct' as const, avatarId: 'u1', accepted: false, ...over });
  it('a stranger’s unaccepted 1-to-1 chat is a request; contacts, groups and old chats never are', () => {
    assert.equal(isMessageRequest(chat({}), () => false), true);
    assert.equal(isMessageRequest(chat({}), () => true), false);
    assert.equal(isMessageRequest(chat({ accepted: true }), () => false), false);
    assert.equal(isMessageRequest(chat({ accepted: undefined }), () => false), false); // from before the update
    assert.equal(isMessageRequest(chat({ type: 'group' }), () => false), false);
    assert.equal(isMessageRequest(chat({ isSelf: true }), () => false), false);
  });
  it('blocked people stay out of the list; saved contacts get accepted', () => {
    const list = [chat({ id: 'a', avatarId: 'x' }), chat({ id: 'b', avatarId: 'y' }), chat({ id: 'c', avatarId: 'z' })];
    assert.deepEqual(requestChats(list, () => false, ['y']).map((c) => c.id), ['a', 'c']);
    assert.deepEqual(autoAcceptable(list, (id) => id === 'z'), ['c']);
  });
});

describe('scheduled messages', () => {
  const now = Date.UTC(2026, 11, 24, 10, 0);
  it('between 1 minute and 30 days ahead', () => {
    assert.ok(scheduleTimeProblem(now + 30_000, now));
    assert.equal(scheduleTimeProblem(now + 61_000, now), null);
    assert.equal(scheduleTimeProblem(now + 30 * 86_400_000, now), null);
    assert.ok(scheduleTimeProblem(now + 31 * 86_400_000, now));
    assert.ok(scheduleTimeProblem(NaN, now));
    for (const q of quickTimes(now)) assert.equal(scheduleTimeProblem(q.at, now), null);
  });
  const item = (id: string, over: Partial<ScheduledItem> = {}): ScheduledItem => ({
    id, chatId: 'c', sendAt: now + 3_600_000, recipients: ['u1'], state: 'scheduled', createdAt: now,
    message: { id: `m-${id}`, chatId: 'c', senderId: 'me', kind: 'text', text: 'hi', createdAt: now + 3_600_000 }, ...over,
  });
  const dto = (id: string, state: ScheduledDTO['state'], over: Partial<ScheduledDTO> = {}): ScheduledDTO => ({ id, chatId: 'c', messageId: `m-${id}`, sendAt: new Date(now + 3_600_000).toISOString(), state, error: null, releasedAt: null, ...over });
  it('reconciles with the server', () => {
    const r = reconcile([item('a'), item('b'), item('c'), item('d')], [dto('a', 'sent', { releasedAt: new Date(now).toISOString() }), dto('b', 'cancelled', { error: 'chat_deleted' }), dto('c', 'scheduled'), dto('z', 'scheduled')]);
    assert.deepEqual(r.sent.map((s) => s.item.id), ['a']);
    assert.equal(r.sent[0].at, now);
    assert.deepEqual(r.failed.map((f) => [f.item.id, f.error]), [['b', 'chat_deleted'], ['d', 'unknown']]);
    assert.deepEqual(r.next.map((i) => [i.id, i.state]), [['b', 'cancelled'], ['c', 'scheduled'], ['d', 'failed']]);
    assert.deepEqual(r.unknown.map((u) => u.id), ['z']);
  });
  it('notices group changes and drops malformed saved items', () => {
    assert.equal(membersChanged({ recipients: ['a', 'b'] }, ['me', 'a', 'b']), false);
    assert.equal(membersChanged({ recipients: ['a', 'b'] }, ['me', 'a', 'c']), true);
    assert.equal(parseScheduled([item('a'), { id: 1 }, null, { ...item('b'), state: 'weird' }]).length, 1);
  });
});

describe('sticker packs', () => {
  const pack = (n: number, mime = 'image/webp', data = WEBP) => JSON.stringify({ v: 1, id: 'pack1234', name: '  My\u202E pack  ', stickers: Array.from({ length: n }, (_, i) => ({ id: `stk${i}xx`, mime, data })) });
  it('recognises real pictures only', () => {
    assert.equal(sniffMime(headOfB64(WEBP)), 'image/webp');
    assert.equal(sniffMime(headOfB64(PNG)), 'image/png');
    assert.equal(sniffMime(headOfB64(Buffer.from('<svg onload=x>').toString('base64'))), null);
  });
  it('reads a shared pack and refuses anything off', () => {
    const p = parsePackFile(pack(3));
    assert.equal(p?.name, 'My pack');
    assert.equal(p?.stickers.length, 3);
    assert.equal(parsePackFile(pack(0)), null);
    assert.equal(parsePackFile(pack(31)), null);
    assert.equal(parsePackFile(pack(1, 'image/png', WEBP)), null); // says PNG, is WebP
    assert.equal(parsePackFile(pack(1, 'image/svg+xml')), null);
    assert.equal(parsePackFile(pack(1, 'image/webp', 'not base64!')), null);
    assert.equal(parsePackFile(pack(1, 'image/webp', WEBP + 'A'.repeat(300_000))), null); // too big
    assert.equal(parsePackFile('{"v":2}'), null);
    assert.equal(parsePackFile('nope'), null);
  });
  it('names, adding twice, the pack limit and the backup size rule', () => {
    assert.equal(cleanPackName(' a\u0007b '), 'ab');
    assert.equal(packFileName('Cats & dogs!'), 'Cats_dogs.pingupstickers');
    const mk = (id: string, size: number): StickerPack => ({ id, name: id, createdAt: 0, origin: 'mine', stickers: [{ id: `${id}-1`, mime: 'image/webp', file: 'a.webp', size }] });
    assert.equal(canAdd([mk('pack1', 1)], 'pack1'), 'have');
    assert.equal(canAdd(Array.from({ length: 30 }, (_, i) => mk(`pk${i}xx`, 1)), 'new1'), 'full');
    assert.equal(fitsBackup([mk('a', 1_000_000), mk('b', 1_000_000)]), true);
    assert.equal(fitsBackup([mk('a', 2_000_000), mk('b', 2_000_000)]), false);
  });
});

describe('broadcast lists', () => {
  it('up to 256 people; only those who have me as a contact get it', () => {
    assert.ok(membersProblem([]));
    assert.ok(membersProblem(Array.from({ length: 257 }, (_, i) => `u${i}`)));
    assert.equal(membersProblem(['a']), null);
    assert.deepEqual(splitReach(['a', 'b', 'c'], ['a', 'c'], ['c']), { to: ['a'], skipped: ['b', 'c'] });
  });
  it('sums up delivery from each 1-to-1 copy', () => {
    const s = { id: 's1', kind: 'text' as const, at: 0, sent: { a: 'ca', b: 'cb', c: 'cc', d: 'cd' }, skipped: ['e'] };
    const st: Record<string, 'read' | 'delivered' | 'sent' | 'failed'> = { ca: 'read', cb: 'delivered', cc: 'failed' };
    const d = deliverySummary(s, (_p, chat) => st[chat]);
    assert.deepEqual([d.total, d.delivered, d.read, d.failed, d.pending, d.skipped], [4, 2, 1, 1, 1, 1]);
  });
  it('names a list and reads saved data safely', () => {
    assert.equal(listNameOf({ name: '', members: ['a', 'b', 'c', 'd'] }, (x) => x.toUpperCase()), 'A, B, C +1');
    assert.equal(listNameOf({ name: ' Team ', members: ['a'] }, (x) => x), 'Team');
    const d = parseBroadcasts({ lists: [{ id: 'blist1', name: 'x', members: ['a', 'a', 'b'], createdAt: 1 }, { id: 'bad' }], sends: { blist1: [{ id: 's', at: 1, sent: {}, skipped: [] }, { nope: 1 }] } });
    assert.deepEqual(d.lists.map((l) => l.members), [['a', 'b']]);
    assert.equal(d.sends.blist1.length, 1);
    assert.deepEqual(parseBroadcasts(null), { lists: [], sends: {} });
  });
});

describe('encrypted payload extras', () => {
  const base = { t: 'msg', chatId: 'c', id: 'm1', at: 1 };
  it('a text keeps a valid link card; a bad one is dropped, the message stays', async () => {
    const { parsePayload } = await import('../src/lib/e2ee/protocol');
    const ok = parsePayload(JSON.stringify({ ...base, kind: 'text', text: 'https://example.org', preview: { url: 'https://example.org', title: 'Hi', evil: 1 } }));
    assert.deepEqual(ok && ok.t === 'msg' ? ok.preview : null, { url: 'https://example.org', title: 'Hi' });
    const bad = parsePayload(JSON.stringify({ ...base, kind: 'text', text: 'x', preview: { url: 'http://192.168.0.1', title: 'x' } }));
    assert.ok(bad && bad.t === 'msg' && bad.text === 'x' && bad.preview === undefined);
  });
  it('the sticker flag only rides on photos', async () => {
    const { parsePayload } = await import('../src/lib/e2ee/protocol');
    const t = parsePayload(JSON.stringify({ ...base, kind: 'text', text: 'x', sticker: { pack: 'p' } }));
    assert.ok(t && t.t === 'msg' && t.sticker === undefined);
  });
});
