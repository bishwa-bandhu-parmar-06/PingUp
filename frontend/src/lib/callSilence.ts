import { contactsStore } from '@/lib/contactsStore';
import { getCatalog } from '@/lib/storage/expo';
import { setSilenceSources } from './callSilenceCore';

/**
 * Wires Settings › Privacy › Calls › Silence unknown callers to this phone: "saved contacts" are the
 * people in the phone's address book who are on PingUp, and silenced call ids are remembered here so
 * Calls can label them.
 */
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
  silenced: (callId) => ids.includes(callId),
});
