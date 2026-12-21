/**
 * Sharing someone's status when they allowed it: the photo / video is copied to this phone, then
 * forwarded (Send to…) or opened in the status editor as my own status.
 */
import { Directory, File, Paths } from 'expo-file-system';
import type { StatusItem } from '@/data/types';
import { nav } from '@/lib/nav';
import { setOutgoing, setPendingPhotos, setPendingVideo } from '@/lib/pendingMedia';
import { STATUS_EDITOR } from '@/lib/statusEditor';

/** What can be shared: photos and videos both ways; text only as my own status. */
export const canForward = (it: StatusItem) => !!it.allowShare && (it.kind === 'image' || it.kind === 'video') && !!it.mediaUrl;
export const canRepost = (it: StatusItem) => !!it.allowShare && (canForward(it) || (it.kind === 'text' && !!it.text));

async function download(it: StatusItem): Promise<{ uri: string; mimeType: string } | null> {
  if (!it.mediaUrl) return null;
  try {
    const dir = new Directory(Paths.cache, 'shared-status');
    if (!dir.exists) dir.create({ intermediates: true });
    const video = it.kind === 'video';
    const dest = new File(dir, `${it.id}.${video ? 'mp4' : 'jpg'}`);
    if (!dest.exists) await File.downloadFileAsync(it.mediaUrl, dest);
    return { uri: dest.uri, mimeType: video ? 'video/mp4' : 'image/jpeg' };
  } catch {
    return null;
  }
}

/** → Send to… (pick chats). False when the file couldn't be fetched. */
export async function forwardStatus(it: StatusItem): Promise<boolean> {
  const f = await download(it);
  if (!f) return false;
  setOutgoing([{ kind: it.kind === 'video' ? 'video' : 'image', uri: f.uri, mimeType: f.mimeType, durationSec: it.durationSec, caption: it.caption }]);
  nav.push({ pathname: '/send-to', params: { depth: '1' } });
  return true;
}

/** → the status editor with it (photo / video). Text statuses are posted by the caller. */
export async function editAsMyStatus(it: StatusItem): Promise<boolean> {
  const f = await download(it);
  if (!f) return false;
  if (it.kind === 'video') {
    setPendingVideo(STATUS_EDITOR, { uri: f.uri, durationSec: it.durationSec });
    nav.push({ pathname: '/video-preview', params: { chatId: STATUS_EDITOR, target: 'status' } });
  } else {
    setPendingPhotos(STATUS_EDITOR, [{ uri: f.uri, mimeType: f.mimeType }]);
    nav.push({ pathname: '/media-preview', params: { chatId: STATUS_EDITOR, target: 'status' } });
  }
  return true;
}
