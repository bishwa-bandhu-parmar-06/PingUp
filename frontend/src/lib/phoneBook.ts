import { Contact, ContactField, getPermissionsAsync, requestPermissionsAsync } from 'expo-contacts';
import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from 'expo-crypto';
import type { BookEntry } from './contactSync';
import { withSystemUi } from '@/lib/appLock';

/** Contacts permission without prompting (used to skip the disclosure once already granted). */
export async function contactsPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  const p = await getPermissionsAsync();
  if (p.granted) return 'granted';
  return p.canAskAgain === false ? 'denied' : 'undetermined';
}

/** Ask the OS for contacts (READ_CONTACTS only) — only after PingUp's disclosure. */
export async function askContactsPermission(): Promise<boolean> {
  return (await withSystemUi(() => requestPermissionsAsync())).granted;
}

/** Names + phone numbers from the address book. Stays on the phone: only hashes are ever sent. */
export async function readPhoneBook(): Promise<BookEntry[]> {
  const rows = await Contact.getAllDetails([ContactField.FULL_NAME, ContactField.PHONES] as const);
  return rows.map((r) => ({
    name: r.fullName ?? '',
    numbers: (r.phones ?? []).map((p) => p.number ?? '').filter(Boolean),
  }));
}

/** sha256(E.164) as lowercase hex — identical to the server's mobile_hash. */
export const sha256Hex = (e164: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, e164, { encoding: CryptoEncoding.HEX });
