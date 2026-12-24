/** What live.ts and the scheduled-messages store tell each other, without native imports (keeps live.ts testable in Node).
 *  lib/scheduledStore.ts fills in the store side when the app loads it. */
import type { Chat, Message } from '@/data/types';

/** live.ts binds the encrypted parts (secure messaging) */
export interface ScheduleBridge {
  encrypt(m: Message, sendAt: number): Promise<{ id: string; recipients: string[]; media?: Message['media']; expiresAt?: number }>;
  sent(m: Message, at: number): Promise<void>;
  chat(chatId: string): Chat | undefined;
  /** "Send now": goes out as a normal message, stamped with the time it really leaves */
  deliver?(m: Message): void;
}

interface StoreSide {
  sync(): Promise<void>;
  sent(id: string, at: number): Promise<void>;
  failed(id: string, error?: string): Promise<void>;
  dropChat(chatId: string): void;
}

let bridge: ScheduleBridge | null = null;
let store: StoreSide | null = null;

export const scheduleHooks = {
  bind: (b: ScheduleBridge | null) => { bridge = b; },
  bridge: () => bridge,
  setStore: (s: StoreSide) => { store = s; },
  sync: () => store?.sync() ?? Promise.resolve(),
  sent: (id: string, at: number) => store?.sent(id, at) ?? Promise.resolve(),
  failed: (id: string, error?: string) => store?.failed(id, error) ?? Promise.resolve(),
  dropChat: (chatId: string) => store?.dropChat(chatId),
};
