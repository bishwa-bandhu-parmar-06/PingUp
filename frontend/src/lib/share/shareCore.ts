/** Share → PingUp: what can be sent from another app's share. Pure (no React Native), unit tested. */
import { t } from '@/i18n/core';

export const SHARE_MAX_BYTES = 32 * 1024 * 1024;
export const SHARE_MAX_CHATS = 5;
export const SHARE_TEXT_MAX = 65_536;

export interface SharedFile { uri: string; name: string; mimeType: string; size: number }
/** shortcutId: the Direct Share target tapped in the share sheet ("chat:<id>") */
export interface IncomingShare { id: string; text?: string; subject?: string; files: SharedFile[]; skipped: { name: string; reason: string }[]; shortcutId?: string }
export type ShareKind = 'image' | 'video' | 'document';
export interface ShareItem { kind: ShareKind; uri: string; mimeType: string; fileName: string; size: number }

const IMAGES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']);
const VIDEOS = new Set(['video/mp4', 'video/3gpp', 'video/webm', 'video/quicktime', 'video/x-matroska']);
/** the document types the chat composer accepts, plus audio files (sent as files, not voice notes) */
const DOCS = new Set([
  'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain', 'application/zip',
]);

/** How one shared file is sent, or null when PingUp can't send it. Only files the native side copied (file://). */
export function classifyShared(f: SharedFile): ShareItem | null {
  const mime = (f.mimeType || '').toLowerCase().split(';')[0].trim();
  if (!f.uri.startsWith('file://') || !(f.size > 0) || f.size > SHARE_MAX_BYTES) return null;
  const kind: ShareKind | null = IMAGES.has(mime) ? 'image' : VIDEOS.has(mime) ? 'video' : DOCS.has(mime) || mime.startsWith('audio/') ? 'document' : null;
  if (!kind) return null;
  return { kind, uri: f.uri, mimeType: mime, fileName: (f.name || 'file').slice(0, 120), size: f.size };
}

/** Text to send: the shared text (and subject, when it adds something), trimmed to the message limit. */
export function sharedText(s: Pick<IncomingShare, 'text' | 'subject'>): string {
  const text = (s.text ?? '').trim();
  const subject = (s.subject ?? '').trim();
  const joined = subject && !text.includes(subject) ? (text ? `${subject}\n${text}` : subject) : text;
  return joined.slice(0, SHARE_TEXT_MAX);
}

export interface SharePlan { items: ShareItem[]; text: string; rejected: number }
/** Files PingUp can send, the text (sent as the caption of a single file, else on its own) and how many were left out. */
export function planShare(s: IncomingShare): SharePlan {
  const items: ShareItem[] = [];
  let rejected = s.skipped.length;
  for (const f of s.files) {
    const it = classifyShared(f);
    if (it) items.push(it);
    else rejected += 1;
  }
  return { items, text: sharedText(s), rejected };
}

/** A short label for the picker header: "Photo", "3 items", "Text". */
export function shareLabel(p: SharePlan): string {
  if (p.items.length > 1) return t('accountExtras.shareItems', { count: p.items.length });
  const one = p.items[0];
  if (one) {
    return t(one.kind === 'image' ? 'common.photo' : one.kind === 'video' ? 'common.video'
      : one.mimeType.startsWith('audio/') ? 'accountExtras.shareAudio' : 'accountExtras.shareFile');
  }
  return t(p.text ? 'accountExtras.shareText' : 'accountExtras.shareNothing');
}
