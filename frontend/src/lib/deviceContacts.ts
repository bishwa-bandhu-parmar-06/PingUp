/**
 * Saving a contact from PingUp's own New contact form. With PingUp's contacts module (this build) the
 * contact goes into the account you pick (Google, Samsung, SIM…); an older build saves it with
 * expo-contacts to the phone's default place.
 */
import { requireOptionalNativeModule } from 'expo';
import { Contact, requestPermissionsAsync } from 'expo-contacts';
import type { DefaultSave, DeviceAccount } from './saveAccounts';

interface PingUpContactsModule {
  getAccounts(): Promise<{ accounts: DeviceAccount[]; default: DefaultSave } | DeviceAccount[]>;
  addContact(c: { givenName: string; familyName: string; phone: string; accountType: string | null; accountName: string | null; note: string | null; username: string | null }): Promise<string>;
}

let mod: PingUpContactsModule | null | undefined;
const native = () => (mod === undefined ? (mod = requireOptionalNativeModule<PingUpContactsModule>('PingUpContacts')) : mod);

/** Can this build list and save into the phone's sync accounts? */
export const canChooseAccount = () => !!native();

/** Contacts permission (READ + WRITE_CONTACTS, asked together): the same one contact sync uses. */
export async function ensureContactsPermission(): Promise<boolean> {
  return (await requestContactsPermission()).granted;
}

/** Ask for contacts access; `canAskAgain: false` = Android won't show the prompt any more (Settings only). */
export async function requestContactsPermission(): Promise<{ granted: boolean; canAskAgain: boolean }> {
  try {
    const p = await requestPermissionsAsync();
    return { granted: p.granted, canAskAgain: p.canAskAgain !== false };
  } catch {
    return { granted: false, canAskAgain: false };
  }
}

/** The phone's "Save to" accounts and its default for new contacts (as its Contacts app shows them). */
export async function getSyncAccounts(): Promise<{ accounts: DeviceAccount[]; default: DefaultSave | null }> {
  const m = native();
  if (!m) return { accounts: [], default: null };
  try {
    const r = await m.getAccounts();
    // an older build of the module returned just the list
    const list = Array.isArray(r) ? r : r?.accounts;
    const def = Array.isArray(r) ? null : r?.default ?? null;
    const accounts = (Array.isArray(list) ? list : []).filter((a) => typeof a?.type === 'string' && typeof a?.name === 'string');
    return { accounts, default: def && typeof def.state === 'string' ? def : null };
  } catch {
    return { accounts: [], default: null };
  }
}

export async function saveDeviceContact(c: { givenName: string; familyName: string; phone: string; account: DeviceAccount | null; note?: string; username?: string }): Promise<void> {
  const note = c.note?.trim() || null;
  const username = c.username?.trim().replace(/^@+/, '') || null;
  const m = native();
  if (m) {
    await m.addContact({ givenName: c.givenName.trim(), familyName: c.familyName.trim(), phone: c.phone, accountType: c.account?.type ?? null, accountName: c.account?.name ?? null, note, username });
    return;
  }
  // older build without PingUp's module: the phone's default account; the username goes into the note
  const fullNote = [note, username ? `PingUp: @${username}` : null].filter(Boolean).join('\n') || undefined;
  await Contact.create({ givenName: c.givenName.trim() || undefined, familyName: c.familyName.trim() || undefined, phones: [{ number: c.phone, label: 'mobile' }], note: fullNote });
}
