/** Dates, times and numbers in the app language (Intl). English keeps PingUp's own short forms ("9:05 am"). */
import { getLocale, intlTag } from './core';

export { formatNumber } from './core';

/** Intl date/time in the app language; any Intl failure falls back to the phone's default. */
export function fmtDate(ts: number | Date, opts: Intl.DateTimeFormatOptions): string {
  const d = ts instanceof Date ? ts : new Date(ts);
  try {
    return new Intl.DateTimeFormat(intlTag(), opts).format(d);
  } catch {
    return d.toLocaleString(undefined, opts);
  }
}

/** Clock time like WhatsApp: "9:05 am" in English, the language's own form otherwise ("9:05 am" → "सुबह 9:05"). */
export function clockTime(ts: number): string {
  if (getLocale() === 'en') {
    const d = new Date(ts);
    return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'am' : 'pm'}`;
  }
  return fmtDate(ts, { hour: 'numeric', minute: '2-digit' });
}

/** "19 December 2026" */
export const longDate = (ts: number) => fmtDate(ts, { day: 'numeric', month: 'long', year: 'numeric' });
/** "19 Dec 2026" */
export const mediumDate = (ts: number) => fmtDate(ts, { day: 'numeric', month: 'short', year: 'numeric' });
/** "19 Dec, 9:05 am" */
export const shortDateTime = (ts: number) => fmtDate(ts, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
/** "Monday" */
export const weekdayLong = (ts: number) => fmtDate(ts, { weekday: 'long' });

/** Language-aware sort of names. */
export function compareText(a: string, b: string): number {
  try {
    return a.localeCompare(b, intlTag());
  } catch {
    return a < b ? -1 : a > b ? 1 : 0;
  }
}
