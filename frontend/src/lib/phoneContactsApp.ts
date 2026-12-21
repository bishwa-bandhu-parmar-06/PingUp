import { Linking } from 'react-native';
import { intentLauncher } from './openFile';

/**
 * Hand-offs to Android's own Contacts app (WhatsApp does the same: PingUp never edits the address book).
 * Both resolve when the user comes back, so the caller can re-sync. false = no app could handle it.
 */

/** "New contact": Android's add-contact screen, number pre-filled when given. */
export async function openNewContact(phone?: string): Promise<boolean> {
  const l = intentLauncher();
  if (!l) return false;
  try {
    await l.startActivityAsync('android.intent.action.INSERT', {
      type: 'vnd.android.cursor.dir/raw_contact',
      ...(phone ? { extra: { phone } } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/** ⋮ › Contacts: the phone's Contacts app. */
export async function openContactsApp(): Promise<boolean> {
  const l = intentLauncher();
  try {
    if (l) await l.startActivityAsync('android.intent.action.VIEW', { data: 'content://contacts/people/' });
    else await Linking.openURL('content://contacts/people/');
    return true;
  } catch {
    return false;
  }
}
