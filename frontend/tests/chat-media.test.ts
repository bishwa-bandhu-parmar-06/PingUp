import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Message } from '../src/data/types';
import { chatMediaOf, fmtBytes, linksIn } from '../src/lib/chatMedia';

const msg = (id: string, over: Partial<Message>): Message => ({ id, chatId: 'c1', senderId: 'me', kind: 'text', time: '', status: 'read', ...over } as Message);

describe('contact info › media, links and docs', () => {
  test('links: http(s) and www., trailing punctuation dropped', () => {
    assert.deepEqual(linksIn('see https://pingup.app/x, and www.example.com.'), ['https://pingup.app/x', 'www.example.com']);
    assert.deepEqual(linksIn('no links here'), []);
  });

  test('counts photos, videos, docs and links; skips deleted / view-once / expired; newest first', () => {
    const ms = [
      msg('1', { kind: 'image', media: { mimeType: 'image/jpeg', size: 1000 } }),
      msg('2', { kind: 'video', media: { mimeType: 'video/mp4', size: 2000 } }),
      msg('3', { kind: 'document', media: { mimeType: 'application/pdf', size: 500 } }),
      msg('4', { kind: 'image', viewOnce: true, media: { mimeType: 'image/jpeg', size: 9 } }),
      msg('5', { kind: 'image', deleted: true, media: { mimeType: 'image/jpeg' } }),
      msg('6', { kind: 'image', media: { mimeType: 'image/jpeg', expired: true } }),
      msg('7', { text: 'https://a.com https://a.com' }),
      msg('8', { kind: 'image', caption: 'www.b.org', media: { mimeType: 'image/jpeg', size: 100 } }),
    ];
    const r = chatMediaOf(ms);
    assert.deepEqual(r.visual.map((m) => m.id), ['8', '2', '1']);
    assert.equal(r.photos.length, 2);
    assert.equal(r.videos.length, 1);
    assert.equal(r.docs.length, 1);
    assert.deepEqual(r.links.map((l) => l.url), ['www.b.org', 'https://a.com']);
    assert.equal(r.total, 6);
    assert.equal(r.bytes, 3600);
  });

  test('sizes read like Manage storage', () => {
    assert.equal(fmtBytes(0), '0 B');
    assert.equal(fmtBytes(5.5 * 1024 * 1024), '5.5 MB');
  });
});
