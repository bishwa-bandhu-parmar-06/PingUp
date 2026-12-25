import { withSystemUi } from '@/lib/appLock';
import { Album, Asset, getPermissionsAsync, requestPermissionsAsync } from 'expo-media-library';
import { chatPrefs } from './chatPrefs';
import { chatSettings, shouldSaveToGallery } from './chatSettings';
import { log } from './storage/expo';

/** The phone's gallery, for Settings › Chats. */
const ALBUM = 'PingUp';

export async function galleryAccess(ask: boolean): Promise<boolean> {
  try {
    const p = ask ? await withSystemUi(() => requestPermissionsAsync(true)) : await getPermissionsAsync(true);
    return p.granted;
  } catch {
    return false;
  }
}

/** messages already copied this session (a chat re-opened doesn't copy again) */
const saved = new Set<string>();

/** A received photo / video finished downloading (a new message): copy it to the gallery when allowed. */
export async function saveReceivedToGallery(m: { id: string; chatId: string; kind: string; viewOnce?: boolean }, fileUri: string): Promise<boolean> {
  if (saved.has(m.id)) return false;
  // a cold start's first media must follow the saved Media visibility choices, not the defaults
  await Promise.all([chatSettings.ready(), chatPrefs.ready()]).catch(() => undefined);
  if (saved.has(m.id)) return false;
  const chatChoice = chatPrefs.get().media[m.chatId];
  if (!shouldSaveToGallery({ global: chatSettings.get().mediaVisibility, chatChoice, kind: m.kind, viewOnce: m.viewOnce })) return false;
  if (!(await galleryAccess(false))) return false;
  saved.add(m.id);
  try {
    const album = await Album.get(ALBUM).catch(() => null);
    const asset = await Asset.create(fileUri, album ?? undefined);
    if (!album) await Album.create(ALBUM, [asset], false).catch(() => undefined);
    return true;
  } catch (e) {
    saved.delete(m.id);
    log.warn('gallery_save_failed', { err: e });
    return false;
  }
}
