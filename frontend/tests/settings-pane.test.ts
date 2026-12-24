import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_PANE_DEPTH, NEVER_IN_PANE, PANE_ROUTES, onPaneWidthChange, paneEntry, popEntry, pushEntry, sameEntry } from '../src/lib/settingsPaneCore';

describe('two-pane Settings: routing', () => {
  test('settings screens open in the pane, with their params; others push as usual', () => {
    assert.deepEqual(paneEntry('/privacy'), { path: '/privacy', params: {} });
    assert.deepEqual(paneEntry({ pathname: '/privacy-option', params: { key: 'lastSeen' } }), { path: '/privacy-option', params: { key: 'lastSeen' } });
    assert.deepEqual(paneEntry('/legal?doc=terms'), { path: '/legal', params: { doc: 'terms' } });
    assert.deepEqual(paneEntry({ pathname: '/notification-tone', params: { cat: 'groups', n: 2, gone: undefined } }), { path: '/notification-tone', params: { cat: 'groups', n: '2' } });
    assert.equal(paneEntry('/chat/[id]'), null);
    assert.equal(paneEntry('/edit-field'), null);
    assert.equal(paneEntry({ pathname: '/profile-qr' }), null);
  });

  test('lock checks and full-screen flows never open in the pane', () => {
    for (const p of ['/chat-unlock', '/chat-lock-settings', '/locked-chats', '/camera', '/delete-account']) {
      assert.ok(NEVER_IN_PANE.has(p));
      assert.equal(PANE_ROUTES.has(p), false, p);
      assert.equal(paneEntry({ pathname: p, params: { then: 'settings' } }), null);
    }
    // App lock asks for the PIN inside its own screen before turning it off or changing it
    assert.ok(PANE_ROUTES.has('/app-lock'));
  });

  test('the in-pane stack: push, same screen again replaces the top, back closes the top', () => {
    const a = paneEntry('/privacy')!;
    const b = paneEntry({ pathname: '/privacy-option', params: { key: 'about' } })!;
    const c = paneEntry({ pathname: '/privacy-option', params: { key: 'groups' } })!;
    let s = pushEntry([a], b);
    assert.deepEqual(s.map((e) => e.path), ['/privacy', '/privacy-option']);
    assert.equal(pushEntry(s, b).length, 2);
    assert.equal(pushEntry(s, c).length, 3);
    assert.ok(sameEntry(b, { path: '/privacy-option', params: { key: 'about' } }));
    assert.equal(sameEntry(b, c), false);
    s = popEntry(s)!;
    assert.deepEqual(s, [a]);
    assert.deepEqual(popEntry(s), []);
    // nothing open: back works as usual (leaves the tab)
    assert.equal(popEntry([]), null);
    let deep = [a];
    for (let i = 0; i < 20; i++) deep = pushEntry(deep, { path: '/legal', params: { doc: String(i) } });
    assert.equal(deep.length, MAX_PANE_DEPTH);
  });

  test('folding the window moves the open screen to its own screen', () => {
    const a = paneEntry('/privacy')!;
    const b = paneEntry('/blocked')!;
    assert.deepEqual(onPaneWidthChange(true, false, [a, b]), b);
    assert.equal(onPaneWidthChange(true, false, []), null);
    assert.equal(onPaneWidthChange(false, true, [a]), null);
    assert.equal(onPaneWidthChange(true, true, [a]), null);
  });

  test('every pane route has a screen in the pane host, and each is a real route file', () => {
    const root = join(__dirname, '..');
    const host = readFileSync(join(root, 'src/components/SettingsPaneHost.tsx'), 'utf8');
    const mapped = [...host.matchAll(/^ {2}'(\/[a-z-]+)': \(\) => require\('@\/app\/([a-z-]+)'\)/gm)];
    assert.deepEqual(mapped.map((m) => m[1]).sort(), [...PANE_ROUTES].sort());
    for (const m of mapped) {
      assert.equal(`/${m[2]}`, m[1]);
      readFileSync(join(root, `src/app/${m[2]}.tsx`));
    }
  });

  test('pane screens read their params through useScreenParams', () => {
    const root = join(__dirname, '..');
    for (const p of PANE_ROUTES) {
      const src = readFileSync(join(root, `src/app${p}.tsx`), 'utf8');
      assert.equal(/useLocalSearchParams/.test(src), false, `${p} must use useScreenParams`);
      assert.equal(/router\.back\(/.test(src), false, `${p} must close with nav.back`);
    }
  });
});
