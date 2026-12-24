/// <reference types="node" />
/** Account / platform and UI fixes from the 2026-12-24 bug hunt. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { setLocale } from '@/i18n/core';
import { addToIndex, cooldownKey, normalizeCooldownId } from '@/lib/cooldownCore';
import { isWideLayout } from '@/lib/splitLayoutCore';
import { clientMapPut, clientMapTake, parseClientMap } from '@/lib/statusSchedule';
import { fontPreview } from '@/lib/statusStyle';
import { ApiError, errorText } from '@/services/api/client';

const src = (f: string) => readFileSync(f, 'utf8');

describe('H14: share intake never reads PingUp’s own files', () => {
  const kt = src('modules/pingup-share/android/src/main/java/app/pingup/share/ShareIntake.kt');
  const mod = src('modules/pingup-share/android/src/main/java/app/pingup/share/PingUpShareModule.kt');
  it('content:// URIs of our own providers are skipped (file:// already is)', () => {
    assert.match(kt, /fun isOwnUri\(ctx: Context, uri: Uri\)/);
    assert.match(kt, /resolveContentProvider\(auth, 0\)/);
    assert.match(kt, /if \(isOwnUri\(ctx, uri\)\) \{ rejected = true;/);
  });
  it('a chat is preselected only for the system sharesheet, and never when a stream was rejected', () => {
    assert.match(kt, /EXTRA_SHORTCUT_ID\)\?\.takeIf \{ it\.length <= 80 && sheet && !rejected \}/);
    // the referrer is read after the intent (and any spoofed EXTRA_REFERRER) is replaced
    const replaced = mod.indexOf('activity?.intent = Intent(Intent.ACTION_MAIN)');
    const referrer = mod.indexOf('activity?.referrer');
    assert.ok(replaced > 0 && referrer > replaced);
  });
});

describe('offline / slow-server start', () => {
  const store = src('src/store/AppStore.tsx');
  it('myId and the session owner come from the stored session before /users/me', () => {
    assert.match(store, /setMyId\(\(cur\) => cur \|\| id\);\s*setSessionOwner\(id\);/);
    assert.match(store, /onSignedIn: \(myId\) => \{\s*setMyId\(myId\);\s*setSessionOwner\(myId\);/);
    assert.match(store, /\.finally\(\(\) => setSessionChecked\(true\)\)/);
  });
  it('hosts wait for this account’s locked list (its database), so nothing locked leaks offline', () => {
    for (const f of ['ShareIntentHost', 'WidgetHost', 'AppShortcutsHost']) assert.match(src(`src/components/${f}.tsx`), /chatLock\.readyFor\(callControls\.myId\)/, f);
    assert.match(src('src/lib/chatLock.ts'), /readyFor\(id: string\) \{\s*return chatLock\.ready\(\) && !!id && \(!storageSupported \|\| currentOwner\(\) === id\);/);
  });
  it('the widget is not blanked before the stored session is read', () => {
    assert.match(src('src/components/WidgetHost.tsx'), /!callControls\.sessionChecked/);
  });
});

describe('resend-code countdown per screen + identifier', () => {
  it('normalises the identifier and never stores it as text', () => {
    assert.equal(normalizeCooldownId('  Priya@Example.COM '), 'priya@example.com');
    assert.equal(normalizeCooldownId('+91 98765-43210'), '+919876543210');
    assert.equal(cooldownKey('login', 'Priya@example.com'), cooldownKey('login', ' priya@EXAMPLE.com'));
    assert.notEqual(cooldownKey('login', 'priya@example.com'), cooldownKey('login', 'rahul@example.com'));
    assert.notEqual(cooldownKey('login', 'a@b.co'), cooldownKey('forgot-password', 'a@b.co'));
    assert.equal(cooldownKey('login'), 'login');
    assert.doesNotMatch(cooldownKey('login', 'priya@example.com'), /priya/);
    assert.match(cooldownKey('login', 'priya@example.com'), /^[A-Za-z0-9._-]+$/);
  });
  it('keeps an index of keys so session end can clear them all', () => {
    assert.deepEqual(addToIndex(null, 'a'), ['a']);
    assert.deepEqual(addToIndex('["a","b"]', 'a'), ['b', 'a']);
    assert.deepEqual(addToIndex('junk', 'x'), ['x']);
    assert.equal(addToIndex(JSON.stringify(Array.from({ length: 60 }, (_, i) => `k${i}`)), 'z').length, 40);
    const layout = src('src/app/_layout.tsx');
    assert.match(layout, /clearCooldowns\(\);\s*const owner = takeSessionOwner\(\);/);
  });
  it('Log in reopens on the code step for the email whose countdown still runs', () => {
    const login = src('src/app/login.tsx');
    assert.match(login, /pendingCodeFor\('login'\)/);
    assert.match(login, /useCooldown\('login', otpEmail\)/);
  });
});

describe('failed scheduled status after a restart', () => {
  it('the phone keeps server id → archive id, handed out once', () => {
    let m = parseClientMap(null);
    m = clientMapPut(m, 's1', 'c1');
    m = clientMapPut(m, 's2', 'c2');
    const { clientId, rest } = clientMapTake(parseClientMap(JSON.stringify(m)), 's1');
    assert.equal(clientId, 'c1');
    assert.deepEqual(rest, { s2: 'c2' });
    assert.equal(clientMapTake(rest, 'nope').clientId, undefined);
    assert.deepEqual(parseClientMap('[1]'), {});
    assert.deepEqual(parseClientMap('{"a":1,"b":"x"}'), { b: 'x' });
    assert.equal(Object.keys(Array.from({ length: 120 }, (_, i) => i).reduce((acc, i) => clientMapPut(acc, `s${i}`, `c${i}`), {})).length, 100);
  });
  it('failed() removes the archive entry even when the list isn’t loaded', () => {
    assert.match(src('src/lib/statusWire.ts'), /const clientId = was\?\.clientId \?\? kept;/);
  });
});

describe('chat lock gaps', () => {
  it('group info asks for the lock like the chat, and both wait for the locked list', () => {
    const gi = src('src/app/group-info/[id].tsx');
    assert.match(gi, /nav\.replace\(\{ pathname: '\/chat-unlock', params: \{ then: chat\.id \} \}\)/);
    assert.match(gi, /if \(!lockKnown \|\| mustUnlock\) return <Screen>\{null\}<\/Screen>;/);
    assert.match(src('src/app/chat/[id].tsx'), /if \(!lockKnown\) return <Screen>\{null\}<\/Screen>;/);
  });
});

describe('server error text', () => {
  it('known codes are translated; unknown ones fall back (server text only on English phones)', () => {
    setLocale('en');
    assert.equal(errorText(new ApiError(429, 'rate_limited', 'Slow down')), 'Too many tries. Wait a moment and try again.');
    assert.equal(errorText(new ApiError(400, 'weird_code', 'Server says no')), 'Server says no');
    assert.equal(errorText(new Error('boom'), 'Fallback'), 'Fallback');
    assert.equal(errorText(new Error('Local translated reason'), 'Fallback', { local: true }), 'Local translated reason');
    setLocale('hi');
    assert.equal(errorText(new ApiError(400, 'weird_code', 'Server says no'), 'X'), 'X');
    assert.notEqual(errorText(new ApiError(429, 'pin_locked', 'Too many wrong PINs')), 'Too many wrong PINs');
    assert.notEqual(errorText(new ApiError(0, 'network', '')), '');
    setLocale('en');
  });
  it('the client’s own fallbacks are translated', () => {
    const c = src('src/services/api/client.ts');
    assert.doesNotMatch(c, /'Can’t reach PingUp/);
    assert.doesNotMatch(c, /\?\? 'Something went wrong'/);
  });
});

describe('communities', () => {
  const info = src('src/app/community-info/[id].tsx');
  const store = src('src/lib/communityStore.ts');
  it('H11: exit / deactivate report success, so the screen leaves with a toast (no "not found" first)', () => {
    assert.match(store, /forget\(id\);\s*return true;\s*\},\s*async deactivate/);
    assert.match(info, /if \(leaving && !info\) return <Screen>\{null\}<\/Screen>;/);
    assert.match(info, /if \(await run\(fn\)\) \{ toast\(done\); nav\.replace\('\/chats'\); \}/);
  });
  it('a member leaves the list only when the server removed them', () => {
    assert.match(info, /\.then\(\(ok\) => \{ if \(ok\) setMembers/);
  });
  it('load errors show Retry', () => {
    for (const f of ['src/app/community/[id].tsx', 'src/app/community-info/[id].tsx']) assert.match(src(f), /<LoadError /, f);
    assert.match(info, /membersFailed \? <LoadError compact/);
  });
  it('no group-limit toast while the community is still loading', () => {
    assert.match(src('src/app/community-add-groups.tsx'), /if \(!info\) return p;/);
  });
});

describe('spinners that never stopped', () => {
  it('two-step, translation, scheduled statuses: error + retry', () => {
    assert.match(src('src/app/two-step.tsx'), /!st && loadFailed \? <LoadError/);
    assert.match(src('src/app/translation-settings.tsx'), /have === null && failed/);
    assert.match(src('src/app/status-scheduled.tsx'), /failed \? <LoadError/);
  });
  it('starred / kept and the archive show loading, not "empty", until loaded', () => {
    const st = src('src/app/starred.tsx');
    assert.equal((st.match(/security && stored === null \? <ActivityIndicator/g) ?? []).length, 2);
    assert.match(src('src/app/status-archive.tsx'), /: <ActivityIndicator style/);
  });
  it('passkeys: a failed load says so', () => {
    assert.match(src('src/components/PasskeysCard.tsx'), /loadFailed \? \(/);
  });
});

describe('other UI', () => {
  it('a failed GIF / sticker download is toasted', () => {
    assert.match(src('src/components/ChatExtras.tsx'), /toast\(t\(kind === 'gifs' \? 'errors\.gifFailed' : 'errors\.stickerFailed'\)\)/);
  });
  it('New broadcast ✓ can’t create two lists', () => {
    assert.match(src('src/app/new-broadcast.tsx'), /const save = \(\) => lock\.run\(/);
  });
  it('holding a sticker asks before removing it', () => {
    const s = src('src/app/sticker-packs.tsx');
    assert.match(s, /onLongPress=\{p\.origin === 'mine' \? \(\) => setStickerAsk/);
    assert.doesNotMatch(s, /onLongPress=\{[^}]*removeSticker/);
  });
  it('Share-to: a second share resets caption and picks; leaving drops the copied files', () => {
    const s = src('src/app/share-to.tsx');
    assert.match(s, /if \(share && share\.id !== shownId\)/);
    assert.match(s, /shareIntake\.done\(\{ sent: false, id: idRef\.current \}\)/);
    assert.match(src('src/lib/share/shareIntake.ts'), /if \(opts\.id && s\?\.id !== opts\.id\) return;/);
  });
  it('the Settings pane has no second bottom inset', () => {
    assert.match(src('src/components/SettingsPaneHost.tsx'), /value=\{\{ \.\.\.insets, bottom: 0 \}\}/);
  });
  it('a landscape phone never gets the tablet split', () => {
    assert.equal(isWideLayout(800, { width: 800, height: 390 }), false, 'phone in landscape');
    assert.equal(isWideLayout(1280, { width: 1280, height: 800 }), true, 'tablet in landscape');
    assert.equal(isWideLayout(800, { width: 800, height: 1280 }), true, 'tablet in portrait');
    assert.equal(isWideLayout(600, { width: 600, height: 960 }), false, 'narrow window');
  });
  it('font buttons preview the person’s own text, whole syllables', () => {
    assert.equal(fontPreview(''), 'Aa');
    assert.equal(fontPreview('  hello'), 'he');
    assert.equal(fontPreview('नमस्ते'), 'नम');
    assert.equal(fontPreview('क्षमा'), 'क्षमा');
    assert.equal(fontPreview('தமிழ்'), 'தமி');
  });
});
