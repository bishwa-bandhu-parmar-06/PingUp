/** One pinned message per chat (WhatsApp's banner at the top), kept in this phone's local database. Observable so
 *  the chat screen's banner updates the moment you pin / unpin. */
import { t } from '@/i18n/core';
import { getCatalog } from '@/lib/storage/expo';

export const PIN_DURATIONS = [
  { value: '24h', get label() { return t('chat.hours', { count: 24 }); }, ms: 24 * 3600_000 },
  { value: '7d', get label() { return t('chat.days', { count: 7 }); }, ms: 7 * 24 * 3600_000 },
  { value: '30d', get label() { return t('chat.days', { count: 30 }); }, ms: 30 * 24 * 3600_000 },
] as const;
export type PinDuration = (typeof PIN_DURATIONS)[number]['value'];

/** saved form: "<messageId>|<expiresAt ms>" (an old value without "|" never expires) */
export const encodePin = (messageId: string, expiresAt: number) => `${messageId}|${Math.round(expiresAt)}`;
export function decodePin(raw: string | null | undefined, now: number): string | null {
  if (!raw) return null;
  const bar = raw.lastIndexOf('|');
  if (bar < 0) return raw;
  const id = raw.slice(0, bar);
  const until = Number(raw.slice(bar + 1));
  if (!id) return null;
  return Number.isFinite(until) && until > now ? id : null;
}

const pins = new Map<string, string | null>();
const raws = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => { version++; listeners.forEach((f) => f()); };
const key = (chatId: string) => `pinnedMessage:${chatId}`;

export const pinnedMessages = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  version: () => version,
  /** undefined until loaded from the database (then the store notifies); null once a pin has expired */
  get(chatId: string): string | null | undefined {
    if (!pins.has(chatId)) void load(chatId);
    const id = pins.get(chatId);
    if (id && decodePin(raws.get(chatId), Date.now()) === null) {
      // expired while the app was open: drop it on the next read (no notify inside a render)
      pins.set(chatId, null);
      raws.delete(chatId);
      void getCatalog().setPref(key(chatId), '').catch(() => {});
      return null;
    }
    return id;
  },
  /** pin for `duration` (default 7 days), or unpin with null */
  set(chatId: string, messageId: string | null, duration: PinDuration = '7d') {
    pins.set(chatId, messageId);
    const ms = PIN_DURATIONS.find((d) => d.value === duration)?.ms ?? PIN_DURATIONS[1].ms;
    const raw = messageId ? encodePin(messageId, Date.now() + ms) : '';
    if (raw) raws.set(chatId, raw); else raws.delete(chatId);
    changed();
    void getCatalog().setPref(key(chatId), raw).catch(() => {});
  },
};

const loading = new Set<string>();
async function load(chatId: string) {
  if (loading.has(chatId)) return;
  loading.add(chatId);
  try {
    const v = await getCatalog().getPref(key(chatId));
    if (!pins.has(chatId)) {
      if (v) raws.set(chatId, v.includes('|') ? v : encodePin(v, Number.MAX_SAFE_INTEGER));
      pins.set(chatId, decodePin(v, Date.now()));
      changed();
    }
  } catch {
    pins.set(chatId, null);
  } finally {
    loading.delete(chatId);
  }
}
