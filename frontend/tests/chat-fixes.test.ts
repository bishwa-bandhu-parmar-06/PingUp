import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { linkHref, splitMessageText } from '../src/lib/chatLinks';
import { firstUnreadId, isNearBottom, searchChat } from '../src/lib/chatExtras';

const linksIn = (text: string) => splitMessageText(text).flatMap((p) => (p.type === 'link' ? [p.href] : []));

describe('message text: links and mentions', () => {
  test('URLs, www. and e-mails become links; trailing punctuation stays text', () => {
    const p = splitMessageText('See https://example.com/a. Or www.pingup.app, mail me@x.io!');
    assert.deepEqual(p.filter((x) => x.type === 'link').map((x) => (x.type === 'link' ? x.href : '')), [
      'https://example.com/a', 'https://www.pingup.app', 'mailto:me@x.io',
    ]);
    assert.equal(p.map((x) => x.text).join(''), 'See https://example.com/a. Or www.pingup.app, mail me@x.io!');
  });
  test('mentions are highlighted, but not the @ inside an e-mail', () => {
    const p = splitMessageText('hi @rohan_k, write to a@b.com');
    assert.deepEqual(p.filter((x) => x.type === 'mention').map((x) => x.text), ['@rohan_k']);
    assert.equal(linksIn('hi @rohan_k, write to a@b.com').length, 1);
  });
  test('a closing bracket that belongs to the link is kept', () => {
    assert.equal(linksIn('(https://en.wikipedia.org/wiki/Foo_(bar))')[0], 'https://en.wikipedia.org/wiki/Foo_(bar)');
  });
  test('nothing unsafe is opened', () => {
    assert.equal(linkHref('javascript:alert(1)'), null);
    assert.deepEqual(splitMessageText('plain text'), [{ type: 'text', text: 'plain text' }]);
  });
});

const msg = (id: string, senderId: string, text = '', kind = 'text') => ({ id, senderId, text, kind });

describe('chat screen: unread divider, scroll, search', () => {
  test('the divider sits above the oldest of the unread messages from others', () => {
    const list = [msg('1', 'a'), msg('2', 'me'), msg('3', 'a'), msg('4', 'x', '', 'system'), msg('5', 'a')];
    assert.equal(firstUnreadId(list, 2), '3');
    assert.equal(firstUnreadId(list, 1), '5');
    assert.equal(firstUnreadId(list, 0), null);
    assert.equal(firstUnreadId(list, 9), '1');
  });
  test('near the bottom only within the threshold', () => {
    assert.equal(isNearBottom(1000, 800, 1900), true);
    assert.equal(isNearBottom(0, 800, 1900), false);
  });
  test('search matches text, captions and file names, skipping deleted messages', () => {
    const list = [
      { ...msg('1', 'a', 'Hello there') },
      { ...msg('2', 'me', ''), caption: 'hello photo', kind: 'image' },
      { ...msg('3', 'a', 'hello'), deleted: true },
      { ...msg('4', 'a', ''), kind: 'document', media: { fileName: 'HELLO.pdf' } },
    ];
    assert.deepEqual(searchChat(list, 'hello'), ['1', '2', '4']);
    assert.deepEqual(searchChat(list, '  '), []);
  });
});
