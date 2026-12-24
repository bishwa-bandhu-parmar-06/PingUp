import type { Locale } from './locales';

/** A string, or plural forms picked by the `count` parameter. */
export type Plural = { one: string; other: string };
export type Entry = string | Plural;
export type Dict = Record<string, Entry>;

/** A translation must have every English key with the same shape (string or plural forms). */
export type Shape<E extends Dict> = { [K in keyof E]: E[K] extends string ? string : Plural };

export type Bundle<E extends Dict> = { en: E } & { [L in Exclude<Locale, 'en'>]: Shape<E> };

/** One namespace of strings in every language; English decides the keys (and their types). */
export function defineStrings<const E extends Dict>(b: { en: E } & { [L in Exclude<Locale, 'en'>]: NoInfer<Shape<E>> }): Bundle<E> {
  return b;
}
