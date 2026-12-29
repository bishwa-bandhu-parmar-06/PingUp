import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCaption, applyTranslation, captionLang, emptyCaptions, needsTranslation, parseCaption, spokenLanguages, visibleCaption } from '../src/lib/captionsCore';

describe('captions in Hindi, shown in English', () => {
  test('the caption carries its language; a bad tag is dropped; old phones without one still work', () => {
    assert.deepEqual(parseCaption({ t: 'cc', text: 'नमस्ते', final: true, lang: 'hi-IN' }), { t: 'cc', text: 'नमस्ते', final: true, lang: 'hi-IN' });
    assert.deepEqual(parseCaption({ t: 'cc', text: 'hi', final: false, lang: '<script>' }), { t: 'cc', text: 'hi', final: false });
    assert.deepEqual(parseCaption({ t: 'cc', text: 'hi', final: false }), { t: 'cc', text: 'hi', final: false });
  });

  test('the script decides: Devanagari is Hindi even from an English recognizer; Latin text is shown as it is', () => {
    assert.equal(captionLang('आप कैसे हैं', 'en-IN'), 'hi');
    assert.equal(captionLang('मी ठीक आहे', 'mr-IN'), 'mr');
    assert.equal(captionLang('வணக்கம்'), 'ta');
    assert.equal(captionLang('kya haal hai', 'hi-IN'), 'en');
    assert.equal(needsTranslation('आप कैसे हैं', 'hi-IN', 'en'), 'hi');
    assert.equal(needsTranslation('how are you', 'en-IN', 'en'), null);
  });

  test('the translation shows; a stale one (the words moved on) is ignored; the last one stays until the next', () => {
    let s = { ...emptyCaptions(), want: true };
    s = applyCaption(s, 'p', { t: 'cc', text: 'आप कैसे', final: false, lang: 'hi-IN' }, 1000);
    assert.equal(visibleCaption(s, 'p', 1000), 'आप कैसे');
    s = applyTranslation(s, 'p', 'आप कैसे', 'How are you');
    assert.equal(visibleCaption(s, 'p', 1000), 'How are you');
    s = applyCaption(s, 'p', { t: 'cc', text: 'आप कैसे हैं', final: true, lang: 'hi-IN' }, 1100);
    assert.equal(visibleCaption(s, 'p', 1100), 'How are you', 'no flicker back to Hindi');
    assert.equal(applyTranslation(s, 'p', 'आप कैसे', 'stale'), s);
    s = applyTranslation(s, 'p', 'आप कैसे हैं', 'How are you?');
    assert.equal(visibleCaption(s, 'p', 1100), 'How are you?');
  });

  test('languages to listen for: my pick first, then the app language, Hindi, English (no repeats)', () => {
    assert.deepEqual(spokenLanguages(null, 'en-IN'), ['en-IN', 'hi-IN']);
    assert.deepEqual(spokenLanguages('hi-IN', 'en-IN'), ['hi-IN', 'en-IN']);
    assert.deepEqual(spokenLanguages(null, 'ta-IN'), ['ta-IN', 'hi-IN', 'en-IN']);
  });
});
