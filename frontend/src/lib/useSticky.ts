import { useState } from 'react';

/** Same value, or objects whose fields are all the same. */
export function sameFields(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && Object.is(x[k], y[k]));
}

/** Keeps the last non-null value so closing sheets/menus can animate out with their content. */
export function useSticky<T>(value: T | null): T | null {
  const [kept, setKept] = useState(value);
  if (value !== null && !sameFields(value, kept)) setKept(value);
  return value ?? kept;
}
