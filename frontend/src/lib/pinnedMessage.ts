/**
 * One pinned message per chat (WhatsApp's banner at the top), kept in this phone's local database.
 * Observable so the chat screen's banner updates the moment you pin / unpin.
 */
import { getCatalog } from '@/lib/storage/expo';

const pins = new Map<string, string | null>();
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
  /** undefined until loaded from the database (then the store notifies) */
  get(chatId: string): string | null | undefined {
    if (!pins.has(chatId)) void load(chatId);
    return pins.get(chatId);
  },
  set(chatId: string, messageId: string | null) {
    pins.set(chatId, messageId);
    changed();
    void getCatalog().setPref(key(chatId), messageId ?? '').catch(() => {});
  },
};

const loading = new Set<string>();
async function load(chatId: string) {
  if (loading.has(chatId)) return;
  loading.add(chatId);
  try {
    const v = await getCatalog().getPref(key(chatId));
    if (!pins.has(chatId)) {
      pins.set(chatId, v || null);
      changed();
    }
  } catch {
    pins.set(chatId, null);
  } finally {
    loading.delete(chatId);
  }
}
