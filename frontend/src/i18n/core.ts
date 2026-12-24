/** t(): typed keys, {placeholders}, plurals by `count`. Pure (no React Native) so lib code and tests can use it. */
import { catalog, type Catalog } from './catalog';
import type { Entry } from './define';
import { LOCALE_INFO, type Locale } from './locales';
import { pluralCategory } from './plural';

type NS = keyof Catalog;
export type TKey = { [N in NS]: `${N & string}.${keyof Catalog[N]['en'] & string}` }[NS];
export type TParams = Record<string, string | number>;

let locale: Locale = 'en';
let version = 0;
const subs = new Set<() => void>();

export const getLocale = () => locale;
/** Bumps on every language change (screens re-create themselves on it). */
export const localeVersion = () => version;
export const intlTag = () => LOCALE_INFO[locale].tag;

export function setLocale(next: Locale) {
  if (next === locale) return;
  locale = next;
  version += 1;
  subs.forEach((f) => f());
}
export function subscribeLocale(f: () => void) {
  subs.add(f);
  return () => { subs.delete(f); };
}

function lookup(ns: string, key: string, l: Locale): Entry | undefined {
  const b = (catalog as unknown as Record<string, Record<Locale, Record<string, Entry> | undefined>>)[ns];
  return b?.[l]?.[key];
}

/** Numbers in placeholders use the language's digits and grouping ("1,234" / "১,২৩৪"). */
export function formatNumber(n: number, l: Locale = locale): string {
  try {
    return new Intl.NumberFormat(LOCALE_INFO[l].tag).format(n);
  } catch {
    return String(n);
  }
}

export function interpolate(s: string, params: TParams | undefined, l: Locale = locale): string {
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (all, name: string) => {
    const v = params[name];
    if (v === undefined) return all;
    return typeof v === 'number' ? formatNumber(v, l) : v;
  });
}

/** Look up `ns.key` in the app language, falling back to English (a missing key never shows raw). */
export function translate(key: string, params?: TParams, l: Locale = locale): string {
  const dot = key.indexOf('.');
  const ns = key.slice(0, dot), k = key.slice(dot + 1);
  let e = lookup(ns, k, l);
  let used = l;
  if (e === undefined || e === '') { e = lookup(ns, k, 'en'); used = 'en'; }
  if (e === undefined) return k;
  if (typeof e !== 'string') {
    const n = typeof params?.count === 'number' ? params.count : Number(params?.count ?? 0);
    e = e[pluralCategory(used, n)] || e.other;
  }
  return interpolate(e, params, used);
}

export const t = (key: TKey, params?: TParams) => translate(key, params);
