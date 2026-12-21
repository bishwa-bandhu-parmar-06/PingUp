import { shouldSilence } from './privacyCore';

/**
 * Silence unknown callers, as the message store sees it (no phone APIs here, so it can be tested):
 * `callSilence.ts` plugs in the saved contacts and where silenced call ids are kept.
 */
interface Sources {
  savedContacts: () => ReadonlySet<string>;
  remember: (callId: string) => void;
  silenced: (callId: string) => boolean;
}
const memory = new Set<string>();
let src: Sources = {
  savedContacts: () => new Set(),
  remember: (id) => void memory.add(id),
  silenced: (id) => memory.has(id),
};
export function setSilenceSources(next: Sources) { src = next; }

/**
 * An incoming call: should it be silenced? (If so it's remembered, so Calls shows it as "Silenced".)
 */
export function silenceIncoming(enabled: boolean, callId: string, callerId: string): boolean {
  if (!shouldSilence(enabled, callerId, src.savedContacts())) return false;
  src.remember(callId);
  return true;
}
export const wasSilenced = (callId: string) => src.silenced(callId);
