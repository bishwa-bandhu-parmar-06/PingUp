import { Share } from 'react-native';
import * as Sharing from 'expo-sharing';
import type { Message } from '@/data/types';
import { withSystemUi } from '@/lib/appLock';
import { t } from '@/i18n';
import { copyText } from '@/lib/selection';
import { getMediaStore } from '@/lib/storage/expo';

/** The decrypted copy of a photo / file on this phone (never the encrypted blob's URL). */
export function localFileOf(m: Message): string | undefined {
  if (!m.media) return undefined;
  const store = getMediaStore();
  const uri = store?.localUri({ id: m.server ? m.id : undefined, clientId: m.clientId, url: m.media.url }) ?? m.media.localUri;
  return uri?.startsWith('file:') ? uri : undefined;
}

export type ShareResult = 'shared' | 'not_downloaded' | 'unavailable';

/** Android's Share sheet: one photo / file shares the file itself (with its type); text messages share their text
 *  (several → WhatsApp's "[time, date] Name: text" lines). */
export async function shareMessages(list: readonly Message[], nameOf: (id: string) => string): Promise<ShareResult> {
  const media = list.find((m) => m.media);
  if (media) {
    const uri = localFileOf(media);
    if (!uri) return 'not_downloaded';
    if (!(await Sharing.isAvailableAsync())) return 'unavailable';
    await withSystemUi(() => Sharing.shareAsync(uri, { mimeType: media.media!.mimeType, dialogTitle: media.media!.fileName ?? t('common.share') }));
    return 'shared';
  }
  const text = copyText(list, nameOf);
  if (!text) return 'unavailable';
  await withSystemUi(() => Share.share({ message: text }));
  return 'shared';
}
