/** Pure helpers for media bubbles (unit tested): document badges and photo-album grouping. */
import type { Message } from '@/data/types';

export interface DocBadge { label: string; color: string }

const BADGES: [RegExp, DocBadge][] = [
  [/^pdf$/, { label: 'PDF', color: '#E5484D' }],
  [/^docx?$|^odt$|^rtf$/, { label: 'DOC', color: '#3E7BFA' }],
  [/^xlsx?$|^ods$|^csv$/, { label: 'XLS', color: '#2F9E5B' }],
  [/^pptx?$|^odp$/, { label: 'PPT', color: '#E8772E' }],
  [/^zip$|^rar$|^7z$|^tar$|^gz$/, { label: 'ZIP', color: '#8E6CEF' }],
  [/^txt$|^md$|^log$/, { label: 'TXT', color: '#6B7280' }],
];
const MIME_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/zip': 'zip',
  'text/plain': 'txt',
  'text/csv': 'csv',
};

/** File extension from the name, else from the MIME type ("" when unknown). */
export function docExt(fileName?: string, mimeType?: string): string {
  const fromName = fileName && /\.([A-Za-z0-9]{1,5})$/.exec(fileName)?.[1];
  return (fromName ?? MIME_EXT[(mimeType ?? '').toLowerCase()] ?? '').toLowerCase();
}

/** "PDF" red, "XLSX" green… (label shows the real extension, colour by family). */
export function docBadge(fileName?: string, mimeType?: string): DocBadge {
  const ext = docExt(fileName, mimeType);
  const hit = BADGES.find(([re]) => re.test(ext));
  return { label: (ext || 'file').toUpperCase().slice(0, 4), color: hit ? hit[1].color : '#6B7280' };
}

/** "Quarterly report final v…2.pdf" — keeps the extension visible when a long name is shortened. */
export function shortFileName(name: string, max = 34): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : '';
  const keep = max - ext.length - 1;
  const head = Math.ceil(keep * 0.7);
  return `${name.slice(0, head)}…${name.slice(name.length - ext.length - (keep - head), name.length - ext.length)}${ext}`;
}

/** A chat row: one message, or an album of consecutive photos. */
export interface Row { key: string; message: Message; album?: Message[] }

/** Photos sent within this long of the previous one, by the same person, join one album. */
export const ALBUM_GROUP_WINDOW_MS = 10 * 60 * 1000;
/** @deprecated same as ALBUM_GROUP_WINDOW_MS */
export const ALBUM_GAP_MS = ALBUM_GROUP_WINDOW_MS;
/** Like WhatsApp: 4+ photos in a row make the 2×2 grid; 1–3 stay single photo bubbles. */
export const MIN_ALBUM = 4;

/**
 * Photos that may sit in a grid: no caption (it would be hidden), not a reply or forward (their
 * labels need a bubble of their own), not view-once / deleted. Reactions are fine: they show on the tile.
 */
const albumable = (m: Message) =>
  m.kind === 'image' && !m.viewOnce && !m.deleted && !!m.media && !m.caption && !m.replyTo && !m.forwarded;

/**
 * WhatsApp-style grouping, purely for display (every photo stays its own encrypted message):
 * MIN_ALBUM+ consecutive uncaptioned photos from the same sender, each within
 * ALBUM_GROUP_WINDOW_MS of the one before, on the same day, become one album row. Anything else in
 * between — text, a call, a notice, another sender, a day divider — ends the album.
 */
export function groupAlbums(messages: Message[]): Row[] {
  const rows: Row[] = [];
  let run: Message[] = [];
  const flush = () => {
    if (run.length >= MIN_ALBUM) rows.push({ key: run[0].id, message: run[0], album: run });
    else for (const m of run) rows.push({ key: m.id, message: m });
    run = [];
  };
  for (const m of messages) {
    const prev = run.at(-1);
    const joins =
      !!prev && albumable(m) && m.senderId === prev.senderId && !m.dayLabel && m.createdAt - prev.createdAt <= ALBUM_GROUP_WINDOW_MS;
    if (joins) {
      run.push(m);
      continue;
    }
    flush();
    if (albumable(m)) run = [m];
    else rows.push({ key: m.id, message: m });
  }
  flush();
  return rows;
}
