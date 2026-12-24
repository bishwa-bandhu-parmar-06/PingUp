/// <reference types="node" />
/** On-device transcripts and translation (the pure decisions), and the tablet split-view breakpoints. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_LANGUAGE_PREFS, isTranslatable, parseLanguagePrefs, planTranslation, speechProblem, speechTagFor, transcribeChoices, translationTarget,
} from '@/lib/language/languageCore';
import { backClosesChat, isWideWidth, listPaneWidth, onWidthChange, SPLIT_MIN_WIDTH } from '@/lib/splitLayoutCore';

describe('split layout', () => {
  it('switches at 720 dp', () => {
    assert.equal(SPLIT_MIN_WIDTH, 720);
    assert.equal(isWideWidth(719), false);
    assert.equal(isWideWidth(720), true);
    assert.equal(isWideWidth(411), false); // a phone
    assert.equal(isWideWidth(1280), true); // a tablet in landscape
  });
  it('list pane is about 360 dp and never more than half', () => {
    assert.equal(listPaneWidth(720), 360);
    assert.equal(listPaneWidth(800), 360);
    assert.equal(listPaneWidth(1200), 384);
    assert.equal(listPaneWidth(2000), 420);
    assert.equal(listPaneWidth(400), 400); // narrow: the list takes the screen
  });
  it('folding with a chat open moves it to its own screen', () => {
    assert.equal(onWidthChange(true, false, 'c1'), 'pushChat');
    assert.equal(onWidthChange(true, false, null), 'none');
    assert.equal(onWidthChange(false, true, 'c1'), 'none');
    assert.equal(onWidthChange(true, true, 'c1'), 'none');
  });
  it('back closes the open chat only on the wide, focused Chats tab', () => {
    assert.equal(backClosesChat(true, 'c1', true), true);
    assert.equal(backClosesChat(true, null, true), false);
    assert.equal(backClosesChat(false, 'c1', true), false);
    assert.equal(backClosesChat(true, 'c1', false), false);
  });
});

describe('transcription', () => {
  it('maps app languages to recognizer tags', () => {
    assert.equal(speechTagFor('hi'), 'hi-IN');
    assert.equal(speechTagFor('en'), 'en-IN');
  });
  it('lists the app language first, then English and Hindi, with pack states', () => {
    const c = transcribeChoices('ta', { installed: ['en-US', 'ta-IN'], pending: ['hi-IN'], supported: ['bn-IN', 'en-IN', 'hi-IN', 'ta-IN'] });
    assert.deepEqual(c.map((x) => `${x.locale}:${x.state}`), ['ta:installed', 'en:installed', 'hi:pending', 'bn:downloadable']);
  });
  it('offers every language as unknown when the service won’t say', () => {
    const c = transcribeChoices('en', { unknown: true });
    assert.equal(c.length, 10);
    assert.equal(c[0].locale, 'en');
    assert.ok(c.every((x) => x.state === 'unknown'));
  });
  it('maps native errors to what to offer', () => {
    assert.equal(speechProblem('ERR_LANGUAGE_UNAVAILABLE'), 'needPack');
    assert.equal(speechProblem('ERR_LANGUAGE_NOT_SUPPORTED'), 'unsupported');
    assert.equal(speechProblem('ERR_DECODE'), 'noFile');
    assert.equal(speechProblem('ERR_PERMISSION'), 'permission');
    assert.equal(speechProblem('weird'), 'failed');
  });
  it('transcripts are on unless turned off', () => {
    assert.deepEqual(parseLanguagePrefs(null), DEFAULT_LANGUAGE_PREFS);
    assert.equal(parseLanguagePrefs('{"voiceTranscripts":false}').voiceTranscripts, false);
    assert.equal(parseLanguagePrefs('not json').voiceTranscripts, true);
  });
});

describe('translation', () => {
  const available = ['en', 'hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'fr'];
  it('translates into the app language when available, else English', () => {
    assert.equal(translationTarget('hi', available), 'hi');
    assert.equal(translationTarget('ml', available), 'en'); // no on-device Malayalam
    assert.equal(translationTarget('pa', available), 'en');
  });
  it('skips emoji, numbers and links', () => {
    assert.equal(isTranslatable('😂😂 123'), false);
    assert.equal(isTranslatable('https://example.com'), false);
    assert.equal(isTranslatable('नमस्ते'), true);
    assert.equal(isTranslatable('ok'), true);
  });
  it('plans what translating needs', () => {
    assert.deepEqual(planTranslation('und', 'en', available, []), { kind: 'unknown' });
    assert.deepEqual(planTranslation('hi-Latn', 'en', available, []), { kind: 'romanized', from: 'hi' });
    assert.deepEqual(planTranslation('en', 'en', available, []), { kind: 'same', from: 'en' });
    assert.deepEqual(planTranslation('sw', 'en', available, []), { kind: 'unsupported', from: 'sw' });
    assert.deepEqual(planTranslation('hi', 'en', available, []), { kind: 'download', from: 'hi', to: 'en', missing: ['hi'] });
    assert.deepEqual(planTranslation('hi', 'ta', available, ['ta']), { kind: 'download', from: 'hi', to: 'ta', missing: ['hi'] });
    assert.deepEqual(planTranslation('hi', 'en', available, ['hi']), { kind: 'ready', from: 'hi', to: 'en' });
    assert.deepEqual(planTranslation('fr', 'hi', available, ['fr', 'hi']), { kind: 'ready', from: 'fr', to: 'hi' });
  });
});
