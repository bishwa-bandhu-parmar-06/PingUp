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
/** other names some apps use for the same type */
const SAME: Record<string, string> = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'video/3gp': 'video/3gpp', 'text/vcard': 'text/x-vcard' };
/** apps and programs are never passed on (malware); every other file goes as a document */
const PROGRAM_TYPES = /android\.package-archive|x-ms-?dos|x-msdownload|x-msi|x-dosexec|x-executable|x-sharedlib|x-sh$|x-shellscript|x-bat|java-archive|x-apple-diskimage/;
const PROGRAM_NAMES = /\.(apk|apks|apkm|xapk|aab|exe|msi|com|scr|bat|cmd|ps1|vbs|js|jar|sh|dex|dmg|lnk)[.\s]*$/i;

/** How one shared file is sent, or null when PingUp can't send it. Only files the native side copied (file://). */
export function classifyShared(f: SharedFile): ShareItem | null {
  const given = (f.mimeType || '').toLowerCase().split(';')[0].trim();
  const mime = SAME[given] ?? (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(given) && given.length <= 120 ? given : 'application/octet-stream');
  if (!f.uri.startsWith('file://') || !(f.size > 0) || f.size > SHARE_MAX_BYTES) return null;
  if (PROGRAM_TYPES.test(mime) || PROGRAM_NAMES.test(f.name || '')) return null;
  const kind: ShareKind = IMAGES.has(mime) ? 'image' : VIDEOS.has(mime) ? 'video' : 'document';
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
