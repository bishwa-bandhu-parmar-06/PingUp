import { contactsStore } from '@/lib/contactsStore';
import { nativeCall } from '@/lib/rtc/nativeCall';
import { getCatalog } from '@/lib/storage/expo';
import { setSilenceSources } from './callSilenceCore';

/** Wires "Silence unknown callers" to this phone's saved contacts and remembers the silenced call ids. */
const KEY = 'calls.silenced';
let ids: string[] = [];
void getCatalog()?.getPref(KEY).then((v) => {
  try {
    const list: unknown = v ? JSON.parse(v) : [];
    if (Array.isArray(list)) ids = [...new Set([...list.filter((x): x is string => typeof x === 'string'), ...ids])].slice(-500);
  } catch { /* nothing saved */ }
}).catch(() => undefined);

setSilenceSources({
  savedContacts: () => new Set((contactsStore.get().book?.onPingUp ?? []).map((r) => r.user.id)),
  remember: (callId) => {
    ids = [...ids.filter((x) => x !== callId), callId].slice(-500);
    void getCatalog()?.setPref(KEY, JSON.stringify(ids)).catch(() => undefined);
  },
  // also the calls the phone silenced from a push while PingUp was closed (modules/pingup-notify)
  silenced: (callId) => ids.includes(callId) || pushSilenced().includes(callId),
});

/** read from the native side at most every few seconds (the Calls tab asks once per row) */
let pushed: { at: number; ids: string[] } = { at: 0, ids: [] };
function pushSilenced() {
  if (Date.now() - pushed.at > 3_000) pushed = { at: Date.now(), ids: nativeCall.silencedCalls() };
  return pushed.ids;
}
