/** Photos picked for a chat, handed to the preview screen (too many / too long for route params). */
export interface PickedPhoto { uri: string; width?: number; height?: number; mimeType?: string }

let pending: { chatId: string; photos: PickedPhoto[] } | null = null;

export function setPendingPhotos(chatId: string, photos: PickedPhoto[]) {
  pending = { chatId, photos };
}

/** The preview screen takes them once (a stale set is never shown for another chat). */
export function takePendingPhotos(chatId: string): PickedPhoto[] {
  const p = pending && pending.chatId === chatId ? pending.photos : [];
  pending = null;
  return p;
}

/** A video picked or recorded for a chat, handed to the video send preview. */
export interface PickedVideo { uri: string; durationSec?: number; width?: number; height?: number; size?: number }
let pendingVideo: { chatId: string; video: PickedVideo } | null = null;
export function setPendingVideo(chatId: string, video: PickedVideo) {
  pendingVideo = { chatId, video };
}
export function takePendingVideo(chatId: string): PickedVideo | null {
  const v = pendingVideo && pendingVideo.chatId === chatId ? pendingVideo.video : null;
  pendingVideo = null;
  return v;
}

/** Media from the Chats tab camera has no chat yet: the editor opens under this key, and when it is done the
 *  finished files wait in `outgoing` until "Send to" picks the chats. */
export const PICK_CHAT = '__pick__';

/** A finished photo / video (edited, cut, compressed), ready to send to any chat or post as a status. */
export interface OutgoingMedia {
  kind: 'image' | 'video';
  uri: string;
  mimeType: string;
  width?: number;
  height?: number;
  durationSec?: number;
  caption?: string;
  hd?: boolean;
  /** photos: Standard / HD / Original (wins over `hd`) */
  quality?: 'standard' | 'hd' | 'original';
  viewOnce?: boolean;
  gif?: boolean;
  /** video: tiny first-frame JPEG (data: URI) */
  thumb?: string;
}
let outgoing: OutgoingMedia[] | null = null;
export function setOutgoing(items: OutgoingMedia[]) {
  outgoing = items.length ? items : null;
}
/** "Send to" reads them while open (kept until sent, so going back to the editor and on again works). */
export const peekOutgoing = (): OutgoingMedia[] | null => outgoing;
export function clearOutgoing() {
  outgoing = null;
}

const IMAGE_MIME = /^image\/(jpeg|png|webp|heic|heif|gif)$/;
export const photoMime = (m?: string | null) => (m && IMAGE_MIME.test(m) ? m : 'image/jpeg');

/** A photo waiting for the square crop before it becomes my profile photo or a group's icon. */
export interface PendingCrop { uri: string; width?: number; height?: number; target: 'profile' | 'group'; chatId?: string }
let pendingCrop: PendingCrop | null = null;
export function setPendingCrop(c: PendingCrop) {
  pendingCrop = c;
}
export function takePendingCrop(): PendingCrop | null {
  const c = pendingCrop;
  pendingCrop = null;
  return c;
}
