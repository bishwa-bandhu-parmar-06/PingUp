import { Album, Asset, AssetField, getPermissionsAsync, MediaType, Query, requestPermissionsAsync } from 'expo-media-library';
import { chatPrefs } from './chatPrefs';
import { chatSettings, recentMediaToSuggest, shouldSaveToGallery } from './chatSettings';
import { log } from './storage/expo';

/**
 * The phone's gallery, for Settings › Chats:
 *  - Media visibility: photos / videos I receive are copied into a "PingUp" album (never view-once;
 *    a chat's own choice in Contact / Group info wins). Only when access was already given — this never
 *    asks in the middle of a chat; turning the setting on asks.
 *  - Recent media suggestions: photos / videos taken in the last few minutes, offered above the
 *    message box (read access, again only when already given).
 */
const ALBUM = 'PingUp';

export async function galleryAccess(write: boolean, ask: boolean): Promise<boolean> {
  try {
    const p = ask ? await requestPermissionsAsync(write, ['photo', 'video']) : await getPermissionsAsync(write, ['photo', 'video']);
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
  const chatChoice = chatPrefs.get().media[m.chatId];
  if (!shouldSaveToGallery({ global: chatSettings.get().mediaVisibility, chatChoice, kind: m.kind, viewOnce: m.viewOnce })) return false;
  if (!(await galleryAccess(true, false))) return false;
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

export interface RecentAsset { id: string; uri: string; video: boolean; width: number; height: number; durationSec?: number; creationTime: number }

/** Photos / videos from the last few minutes not dismissed yet (empty without read access — never asks). */
export async function recentMedia(dismissed: ReadonlySet<string>, now = Date.now()): Promise<RecentAsset[]> {
  if (!(await galleryAccess(false, false))) return [];
  try {
    const assets = await new Query()
      .within(AssetField.MEDIA_TYPE, [MediaType.IMAGE, MediaType.VIDEO])
      .orderBy({ key: AssetField.CREATION_TIME, ascending: false })
      .limit(8)
      .exe();
    const rows = await Promise.all(assets.map(async (a): Promise<RecentAsset | null> => {
      try {
        const [uri, type, width, height, duration, created] = await Promise.all([a.getUri(), a.getMediaType(), a.getWidth(), a.getHeight(), a.getDuration(), a.getCreationTime()]);
        const video = type === MediaType.VIDEO;
        return { id: a.id, uri, video, width, height, durationSec: video ? duration ?? undefined : undefined, creationTime: created ?? 0 };
      } catch {
        return null;
      }
    }));
    return recentMediaToSuggest(rows.filter((r): r is RecentAsset => !!r), now, dismissed);
  } catch {
    return [];
  }
}
