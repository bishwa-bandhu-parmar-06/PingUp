/** Contact and location messages: what travels inside the encryption, and how they read in previews.
 *  Pure (no React Native), so it is unit-tested. */
import { t } from '@/i18n/core';

export interface SharedContact {
  name: string;
  /** up to MAX_PHONES numbers as written in the sender's phone book */
  phones: { number: string; label?: string; e164?: string }[];
}
export interface SharedLocation {
  lat: number;
  lng: number;
  /** metres, as reported by the phone */
  accuracy?: number;
}

export const MAX_PHONES = 5;
const MAX_NAME = 120;
const MAX_NUMBER = 40;
const MAX_LABEL = 30;
const E164 = /^\+[1-9]\d{7,14}$/;

const clean = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max);

/** From a picked phone-book entry; null when it has no name and no number worth sending. */
export function buildContact(
  name: string | null | undefined,
  phones: { number?: string | null; label?: string | null }[],
  /** the sender's own normaliser: "98765 43210" only means something in the sender's country */
  toE164: (raw: string) => string | undefined = () => undefined,
): SharedContact | null {
  const seen = new Set<string>();
  const list: SharedContact['phones'] = [];
  for (const p of phones) {
    const number = clean(p.number ?? '', MAX_NUMBER);
    const key = number.replace(/[^\d+]/g, '');
    if (key.replace(/\D/g, '').length < 3 || seen.has(key)) continue;
    seen.add(key);
    const label = p.label ? clean(p.label, MAX_LABEL) : '';
    const e164 = toE164(number);
    list.push({ number, ...(label ? { label } : {}), ...(e164 && E164.test(e164) ? { e164 } : {}) });
    if (list.length === MAX_PHONES) break;
  }
  const n = clean(name ?? '', MAX_NAME) || list[0]?.number || '';
  return list.length ? { name: n, phones: list } : null;
}

/** Strict check of a received contact (a hostile sender can't push odd shapes into the store). */
export function validContact(v: unknown): v is SharedContact {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  if (typeof c.name !== 'string' || !c.name.trim() || c.name.length > MAX_NAME) return false;
  if (!Array.isArray(c.phones) || c.phones.length < 1 || c.phones.length > MAX_PHONES) return false;
  return c.phones.every((p) => {
    if (!p || typeof p !== 'object') return false;
    const x = p as Record<string, unknown>;
    return typeof x.number === 'string' && x.number.length >= 3 && x.number.length <= MAX_NUMBER
      && (x.label === undefined || (typeof x.label === 'string' && x.label.length <= MAX_LABEL))
      && (x.e164 === undefined || (typeof x.e164 === 'string' && E164.test(x.e164)));
  });
}

/** Coordinates rounded to ~1 m: enough to find someone, no false precision. */
export function buildLocation(lat: number, lng: number, accuracy?: number | null): SharedLocation | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const r = (x: number) => Math.round(x * 1e5) / 1e5;
  const loc: SharedLocation = { lat: r(lat), lng: r(lng) };
  if (accuracy != null && Number.isFinite(accuracy) && accuracy > 0) loc.accuracy = Math.round(Math.min(accuracy, 100_000));
  return loc;
}

export function validLocation(v: unknown): v is SharedLocation {
  if (!v || typeof v !== 'object') return false;
  const l = v as Record<string, unknown>;
  const n = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  return n(l.lat) && n(l.lng) && Math.abs(l.lat) <= 90 && Math.abs(l.lng) <= 180
    && (l.accuracy === undefined || (n(l.accuracy) && l.accuracy > 0 && l.accuracy <= 100_000));
}

/** "Asha Rao" / "Location" — previews, quotes, notifications, chat list. */
export const contactLabel = (c?: SharedContact) => c?.name || t('common.contact');
export const locationLabel = () => t('common.location');

/** "12.97160, 77.59460" */
export const coordsText = (l: SharedLocation) => `${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}`;

/** "±12 m" / "±1.2 km" */
export function accuracyText(m?: number): string {
  if (!m) return '';
  return m < 1000 ? `±${Math.round(m)} m` : `±${(m / 1000).toFixed(1)} km`;
}

/** Opens the phone's maps app at the pin (handled on the phone: no map service involved). */
export const geoUri = (l: SharedLocation) => `geo:${l.lat},${l.lng}?q=${l.lat},${l.lng}(Shared%20location)`;
/** Browser fallback when no maps app takes geo: */
export const mapsWebUrl = (l: SharedLocation) => `https://www.google.com/maps/search/?api=1&query=${l.lat},${l.lng}`;

/** Plain-text form (export, servers without encryption): never loses the content. */
export const contactText = (c: SharedContact) =>
  [t('msgExtras.contactLine', { name: c.name }), ...c.phones.map((p) => (p.label ? `${p.label}: ${p.number}` : p.number))].join('\n');
// in the sender's language: only older apps without cards ever show it
export const locationText = (l: SharedLocation) => t('msgExtras.locationLine', { url: mapsWebUrl(l) });
