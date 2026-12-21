import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  DEFAULT_PRIVACY, levelSummary, PAGES, parsePrivacy, sendsReadReceipt, settingsPatch, shouldSilence, shownReceipt,
} from '../src/lib/privacyCore';
import { setSilenceSources, silenceIncoming, wasSilenced } from '../src/lib/callSilenceCore';

test('server reply → choices, with the "except" lists as ids; junk falls back to defaults', () => {
  const p = parsePrivacy({
    privacy: { lastSeen: 'except', online: 'same', avatar: 'nobody', about: 'contacts', groups: 'except' },
    exceptions: { lastSeen: [{ id: 'u1', name: 'A' }, { id: 'u1' }], avatar: [], about: ['u2'], groups: [{ id: 'u3' }] },
  });
  assert.equal(p.lastSeen, 'except');
  assert.equal(p.online, 'same');
  assert.equal(p.groups, 'except');
  assert.deepEqual(p.exceptions, { lastSeen: ['u1'], avatar: [], about: ['u2'], groups: ['u3'] });
  assert.deepEqual(parsePrivacy(null), DEFAULT_PRIVACY);
  assert.equal(parsePrivacy({ privacy: { lastSeen: 'friends', groups: 'nobody' } }).lastSeen, DEFAULT_PRIVACY.lastSeen);
  assert.equal(parsePrivacy({ privacy: { groups: 'nobody' } }).groups, 'everyone', 'groups has no "nobody" (WhatsApp)');
});

test('saving sends only what changed, in the server’s shape', () => {
  assert.deepEqual(settingsPatch({ avatar: 'contacts' }), { privacy: { avatar: 'contacts' } });
  assert.deepEqual(settingsPatch({ groups: 'except', exceptions: { groups: ['u1'] } }), { privacy: { groups: 'except' }, exceptions: { groups: ['u1'] } });
  assert.deepEqual(settingsPatch({ exceptions: { about: [] } }), { exceptions: { about: [] } });
});

test('labels and pages', () => {
  assert.equal(levelSummary('everyone', 0), 'Everyone');
  assert.equal(levelSummary('except', 3), '3 contacts excluded');
  assert.equal(levelSummary('except', 0), 'My contacts except…');
  assert.deepEqual(PAGES.groups.levels, ['everyone', 'contacts', 'except']);
  assert.deepEqual(PAGES.lastSeen.levels, ['everyone', 'contacts', 'except', 'nobody']);
});

test('silence unknown callers: a saved contact rings, an unknown caller is silenced and logged', () => {
  const saved = new Set(['friend']);
  assert.equal(shouldSilence(true, 'friend', saved), false);
  assert.equal(shouldSilence(true, 'stranger', saved), true);
  assert.equal(shouldSilence(false, 'stranger', saved), false, 'switch off: everyone rings');

  const remembered: string[] = [];
  setSilenceSources({ savedContacts: () => saved, remember: (id) => void remembered.push(id), silenced: (id) => remembered.includes(id) });
  assert.equal(silenceIncoming(true, 'call-1', 'friend'), false);
  assert.equal(silenceIncoming(true, 'call-2', 'stranger'), true);
  assert.deepEqual(remembered, ['call-2']);
  assert.equal(wasSilenced('call-2'), true, 'Calls shows it as silenced');
  assert.equal(wasSilenced('call-1'), false);
});

test('the call handler uses it: no ring screen, quiet notice, silenced in Calls', () => {
  const live = readFileSync('src/store/live.ts', 'utf8');
  const handler = live.slice(live.indexOf("listen('call:incoming'"), live.indexOf("listen('call:ringing'"));
  assert.ok(handler.indexOf('silenceIncoming(') > 0 && handler.indexOf('silenceIncoming(') < handler.indexOf("type: 'SET_INCOMING_CALL'"), 'decided before the call screen');
  assert.match(handler, /Silenced \$\{p\.media\} call/);
  assert.match(live, /silenced: !c\.isGroup && c\.direction === 'incoming' && wasSilenced\(c\.id\)/);
  assert.match(readFileSync('src/app/(tabs)/calls.tsx', 'utf8'), /Silenced · \$\{c\.when\}/);
  assert.match(readFileSync('src/store/reducer.ts', 'utf8'), /silenceUnknown: false/, 'off by default (WhatsApp)');
});

test('read receipts: 1-to-1 only and mutual; groups unaffected', () => {
  assert.equal(sendsReadReceipt(false, 'direct'), false);
  assert.equal(sendsReadReceipt(false, 'group'), true);
  assert.equal(sendsReadReceipt(true, 'direct'), true);
  assert.equal(shownReceipt('read', false, 'direct'), 'delivered', 'mine off → I don’t see theirs');
  assert.equal(shownReceipt('read', false, 'group'), 'read');
  assert.equal(shownReceipt('read', true, 'direct'), 'read');
  const secure = readFileSync('src/store/secure.ts', 'utf8');
  assert.match(secure, /sendsReadReceipt\(getState\(\)\.settings\.readReceipts, chat\.type\)/);
  assert.match(secure, /shownReceipt\(p\.status/);
});

test('every Privacy row opens its page, and every page exists', () => {
  const src = readFileSync('src/app/privacy.tsx', 'utf8');
  for (const [route, file] of [
    ["params: { key: 'lastSeen' }", 'privacy-option'], ["params: { key: 'avatar' }", 'privacy-option'], ["params: { key: 'about' }", 'privacy-option'],
    ["params: { key: 'groups' }", 'privacy-option'], ["'/status-privacy'", 'status-privacy'], ["'/disappearing'", 'disappearing'],
    ["'/live-location'", 'live-location'], ["'/privacy-calls'", 'privacy-calls'], ["'/contact-settings'", 'contact-settings'],
    ["'/app-lock'", 'app-lock'], ["then: 'settings'", 'chat-unlock'],
  ] as const) {
    assert.ok(src.includes(route), `Privacy links ${route}`);
    assert.ok(existsSync(`src/app/${file}.tsx`), `${file}.tsx exists`);
  }
  assert.doesNotMatch(src, /Two-step verification/, 'the fake row is gone');
  assert.match(src, /title="Allow camera effects"/);
  assert.match(readFileSync('src/app/camera.tsx', 'utf8'), /cameraEffects \? <RoundButton label="Effects"/, 'the switch hides the Effects button');
});

test('"My contacts except…" uses the shared contact picker and saves list + choice together', () => {
  const opt = readFileSync('src/app/privacy-option.tsx', 'utf8');
  assert.match(opt, /pathname: '\/status-audience', params: \{ setting: key \}/);
  const picker = readFileSync('src/app/status-audience.tsx', 'utf8');
  assert.match(picker, /privacy\.save\(\{ \[setting\]: 'except', exceptions: \{ \[setting\]: picked \} \}\)/);
  const updates = readFileSync('src/app/(tabs)/updates.tsx', 'utf8');
  assert.doesNotMatch(updates, /label="Status privacy"[^\n]*'\/privacy'/, 'Updates › 🔒 opens Status privacy');
});
