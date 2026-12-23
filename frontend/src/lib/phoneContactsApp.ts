import { Linking } from 'react-native';
import { withSystemUi } from '@/lib/appLock';
import { intentLauncher } from './openFile';

/** Hand-offs to Android's own Contacts app (WhatsApp does the same: PingUp never edits the address book). Both
 *  resolve when the user comes back, so the caller can re-sync. false = no app could handle it. */

/** "New contact": Android's add-contact screen, filled in. The person saves it there (and chooses the account), so
 *  PingUp doesn't hold WRITE_CONTACTS. Resolves when they come back. */
export async function openNewContact(c: { phone?: string; name?: string; notes?: string }): Promise<'saved' | 'cancelled' | 'unavailable'> {
  const l = intentLauncher();
  if (!l) return 'unavailable';
  // ContactsContract.Intents.Insert keys; the last one makes the Contacts app return here after saving
  const extra: Record<string, string | boolean> = { finishActivityOnSaveCompleted: true };
  if (c.phone) extra.phone = c.phone;
  if (c.name) extra.name = c.name;
  if (c.notes) extra.notes = c.notes;
  try {
    const r = await withSystemUi(() => l.startActivityAsync('android.intent.action.INSERT', { type: 'vnd.android.cursor.dir/raw_contact', extra }));
    return r.resultCode === l.ResultCode.Success ? 'saved' : 'cancelled';
  } catch {
    return 'unavailable';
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
