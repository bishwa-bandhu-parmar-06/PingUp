import { PermissionsAndroid, Platform } from 'react-native';
import { Contact, ContactField, getPermissionsAsync, requestPermissionsAsync } from 'expo-contacts';
import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from 'expo-crypto';
import type { BookEntry } from './contactSync';

/** Contacts permission without prompting (used to skip the disclosure once already granted). */
export async function contactsPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  const p = await getPermissionsAsync();
  if (p.granted) return 'granted';
  // Contacts access is READ + WRITE_CONTACTS (one "Contacts" prompt). Someone who allowed contacts on a
  // build without WRITE_CONTACTS still holds READ: Android adds WRITE from the same group without
  // showing anything, so they aren't asked again after the update.
  if (Platform.OS === 'android' && (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_CONTACTS).catch(() => false))) {
    const r = await requestPermissionsAsync().catch(() => null);
    if (r?.granted) return 'granted';
  }
  return p.canAskAgain === false ? 'denied' : 'undetermined';
}

/** Ask the OS for contacts (READ + WRITE_CONTACTS, one prompt) — only after PingUp's disclosure. */
export async function askContactsPermission(): Promise<boolean> {
  return (await requestPermissionsAsync()).granted;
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
