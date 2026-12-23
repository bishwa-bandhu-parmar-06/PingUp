import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { withSystemUi } from '@/lib/appLock';

type IntentLauncherModule = typeof import('expo-intent-launcher');
let launcher: IntentLauncherModule | null | undefined;
/** Loaded only if this build has the native module (older installs fall back to the share sheet). */
function getLauncher(): IntentLauncherModule | null {
  if (launcher === undefined) {
    try {
      if (!requireOptionalNativeModule('ExpoIntentLauncher')) launcher = null;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      else launcher = require('expo-intent-launcher') as IntentLauncherModule;
    } catch {
      launcher = null;
    }
  }
  return launcher;
}

/** expo-intent-launcher, or null when this build doesn't have it. */
export const intentLauncher = getLauncher;

/** FLAG_GRANT_READ_URI_PERMISSION: the viewer app may read our private file through the content URI. */
const FLAG_GRANT_READ_URI_PERMISSION = 1;

export type OpenResult = 'opened' | 'no_app' | 'error';

/** Open a downloaded (decrypted) file in the phone's default app for its type — PDF viewer, Sheets, Docs… — like
 *  WhatsApp. Our file stays private; the app gets a temporary read grant via a content URI. */
export async function openWithDefaultApp(fileUri: string, mimeType: string): Promise<OpenResult> {
  const IntentLauncher = Platform.OS === 'android' ? getLauncher() : null;
  if (!IntentLauncher) {
    if (!(await Sharing.isAvailableAsync())) return 'no_app';
    await withSystemUi(() => Sharing.shareAsync(fileUri, { mimeType }));
    return 'opened';
  }
  try {
    const data = new File(fileUri).contentUri;
    await withSystemUi(() => IntentLauncher.startActivityAsync('android.intent.action.VIEW', { data, type: mimeType, flags: FLAG_GRANT_READ_URI_PERMISSION }));
    return 'opened';
  } catch (e) {
    return /activity|no app|not found|resolve/i.test(String((e as Error)?.message ?? e)) ? 'no_app' : 'error';
  }
}

/** "Send to…" fallback when no app can view the file. */
export async function shareFile(fileUri: string, mimeType: string, title?: string) {
  if (await Sharing.isAvailableAsync()) await withSystemUi(() => Sharing.shareAsync(fileUri, { mimeType, dialogTitle: title }));
}
