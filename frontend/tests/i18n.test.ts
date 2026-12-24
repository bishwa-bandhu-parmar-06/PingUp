/// <reference types="node" />
/** App languages: every locale has every English key (same shape, same placeholders), fallbacks and plural rules. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { catalog } from '@/i18n/catalog';
import { setLocale, translate } from '@/i18n/core';
import type { Entry } from '@/i18n/define';
import { LOCALES, matchLocale, parsePref, resolveLocale } from '@/i18n/locales';
import { pluralCategory } from '@/i18n/plural';
import { clockTime } from '@/i18n/format';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const forms = (e: Entry) => (typeof e === 'string' ? [e] : [e.one, e.other]);

describe('i18n catalog', () => {
  for (const [ns, bundle] of Object.entries(catalog)) {
    const en = bundle.en as Record<string, Entry>;
    for (const l of LOCALES) {
      if (l === 'en') continue;
      it(`${ns}: ${l} has every key with the same shape and placeholders`, () => {
        const tr = (bundle as unknown as Record<string, Record<string, Entry>>)[l];
        assert.ok(tr, `${ns} has no ${l} block`);
        for (const [k, e] of Object.entries(en)) {
          const x = tr[k];
          assert.ok(x !== undefined && x !== '', `${ns}.${k} missing in ${l}`);
          assert.equal(typeof x, typeof e, `${ns}.${k} in ${l}: string vs plural`);
          const want = placeholders(forms(e).join(' '));
          // each form keeps English's placeholders ({count} may be dropped from a singular, as in "one message")
          for (const f of forms(x)) {
            const got = placeholders(f);
            for (const p of got) assert.ok(want.includes(p), `${ns}.${k} in ${l} has unknown {${p}}`);
            for (const p of want) if (p !== 'count') assert.ok(got.includes(p), `${ns}.${k} in ${l} lacks {${p}}`);
          }
        }
        for (const k of Object.keys(tr)) assert.ok(k in en, `${ns}.${k} in ${l} is not an English key`);
      });
    }
  }
});

describe('t()', () => {
  it('falls back to English and never shows a raw key path', () => {
    setLocale('hi');
    assert.equal(translate('common.cancel'), 'रद्द करें');
    assert.equal(translate('common.noSuchKey'), 'noSuchKey');
    setLocale('en');
    assert.equal(translate('common.cancel'), 'Cancel');
  });
  it('interpolates and picks plural forms by count with the locale’s digits', () => {
    setLocale('en');
    assert.equal(translate('common.selected', { count: 1 }), '1 selected');
    assert.equal(translate('common.selected', { count: 1234 }), '1,234 selected');
    setLocale('hi');
    assert.equal(translate('common.selected', { count: 0 }), '0 चुना गया');
    assert.equal(translate('common.selected', { count: 3 }), '3 चुने गए');
    setLocale('en');
  });
});

describe('plural rules', () => {
  it('follow CLDR for each language', () => {
    assert.equal(pluralCategory('en', 0), 'other');
    assert.equal(pluralCategory('en', 1), 'one');
    assert.equal(pluralCategory('hi', 0), 'one');
    assert.equal(pluralCategory('bn', 1), 'one');
    assert.equal(pluralCategory('hi', 2), 'other');
    assert.equal(pluralCategory('mr', 0), 'other');
    assert.equal(pluralCategory('pa', 0), 'one');
    assert.equal(pluralCategory('ta', 1), 'one');
  });
});

describe('language choice', () => {
  it('system default picks the first phone language the app has, else English', () => {
    assert.equal(matchLocale(['fr-FR', 'hi-IN']), 'hi');
    assert.equal(matchLocale(['en-IN', 'ta-IN']), 'en');
    assert.equal(matchLocale(['de-DE']), 'en');
    assert.equal(matchLocale(['pa-Guru-IN']), 'pa');
    assert.equal(resolveLocale('system', ['mr_IN']), 'mr');
    assert.equal(resolveLocale('kn', ['hi-IN']), 'kn');
  });
  it('a saved choice is read defensively', () => {
    assert.equal(parsePref('ml'), 'ml');
    assert.equal(parsePref('xx'), 'system');
    assert.equal(parsePref(null), 'system');
  });
  it('English clock time keeps PingUp’s short form', () => {
    setLocale('en');
    const d = new Date(2026, 0, 5, 21, 7).getTime();
    assert.equal(clockTime(d), '9:07 pm');
  });
});
