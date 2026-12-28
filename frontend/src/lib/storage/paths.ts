/** Vaanio's private storage layout — everything lives under the app's own document directory
 *  (`documentDirectory/PingUp/…`), which Android/iOS never show in the Gallery or other apps. */
export const ROOT_NAME = 'PingUp';

export const FOLDERS = {
  sent: 'Media/Sent',
  received: 'Media/Received',
  recordings: 'Recordings',
  logs: 'Logs',
} as const;
export type FolderKey = keyof typeof FOLDERS;

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/3gpp': '3gp',
  'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/webm': 'webm',
  'application/pdf': 'pdf', 'text/plain': 'txt', 'application/zip': 'zip',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/x-vcard': 'vcf', 'text/csv': 'csv', 'text/comma-separated-values': 'csv', 'text/html': 'html', 'text/calendar': 'ics', 'application/json': 'json', 'application/rtf': 'rtf',
  'application/epub+zip': 'epub', 'application/vnd.rar': 'rar', 'application/x-rar-compressed': 'rar', 'application/x-7z-compressed': '7z',
  'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/avif': 'avif', 'video/x-msvideo': 'avi', 'video/x-matroska': 'mkv',
};
export const extFor = (mime: string) => EXT[mime.toLowerCase()] ?? 'bin';

/** A file name that can't escape its folder or confuse a file system: no separators, no "..", no control or
 *  reserved characters, bounded length, extension kept. */
export function safeFileName(name: string, fallback = 'file'): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .replace(/\.{2,}/g, '.');
  const base = cleaned || fallback;
  if (base.length <= 80) return base;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 && base.length - dot <= 8 ? base.slice(dot) : '';
  return base.slice(0, 80 - ext.length) + ext;
}

/** Stored name for a chat file: the message's id + its type's extension (ids are [A-Za-z0-9_-]). */
export function mediaFileName(id: string, mimeType: string): string {
  const safeId = id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'media';
  return `${safeId}.${extFor(mimeType)}`;
}

/** "Media/Sent/abc.jpg" — always relative to the Vaanio root. */
export function relPath(folder: FolderKey, name: string): string {
  return `${FOLDERS[folder]}/${safeFileName(name)}`;
}

/** Is `uri` a file inside the Vaanio root (and nowhere else)? Rejects traversal, encoded traversal and look-alike
 *  siblings ("…/PingUpEvil/…"). Every delete/share goes through this check. */
export function isInsidePingUp(uri: string, rootUri: string): boolean {
  if (!uri || !rootUri) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    return false;
  }
  const root = rootUri.replace(/\/+$/, '');
  if (!decoded.startsWith(`${root}/`)) return false;
  const rest = decoded.slice(root.length + 1);
  if (!rest || rest.includes('\\')) return false;
  return rest.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/* ---------- logs ---------- */
const pad = (n: number) => String(n).padStart(2, '0');
export const logFileName = (d: Date) => `vaanio-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`;
// old "pingup-" files still count, so they show and expire
const LOG_RE = /^(?:vaanio|pingup)-(\d{4})-(\d{2})-(\d{2})\.log$/;

/** Log files older than `keepDays` days (by the date in their name) — deleted on rotation. */
export function expiredLogs(names: string[], now: Date, keepDays = 7): string[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const cutoff = today - (keepDays - 1) * 86_400_000;
  return names.filter((n) => {
    const m = LOG_RE.exec(n);
    if (!m) return false;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() < cutoff;
  });
}
export const isLogFile = (name: string) => LOG_RE.test(name);

/** "1.4 MB" */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
