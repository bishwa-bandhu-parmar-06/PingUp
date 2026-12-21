import type { Message } from '@/data/types';

/** http(s) links and bare www. links in a message's text */
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;
export const linksIn = (text?: string) => (text ? [...text.matchAll(URL_RE)].map((m) => m[0]) : []);

export interface ChatMedia {
  /** photos + videos, newest first (the Contact info strip, All media › Recent) */
  visual: Message[];
  photos: Message[];
  videos: Message[];
  docs: Message[];
  /** each link once, newest first, with the message it came from */
  links: { url: string; m: Message }[];
  total: number;
  /** bytes of this chat's media (what Manage storage would free) */
  bytes: number;
}

/** Everything shareable in a chat — skips deleted, expired, view-once and system messages. */
export function chatMediaOf(messages: Message[]): ChatMedia {
  const ok = messages.filter((m) => !m.deleted && m.kind !== 'system' && !m.viewOnce);
  const withMedia = ok.filter((m) => m.media && !m.media.expired).reverse();
  const photos = withMedia.filter((m) => m.kind === 'image');
  const videos = withMedia.filter((m) => m.kind === 'video');
  const docs = withMedia.filter((m) => m.kind === 'document');
  const visual = withMedia.filter((m) => m.kind === 'image' || m.kind === 'video');
  const seen = new Set<string>();
  const links: { url: string; m: Message }[] = [];
  for (const m of [...ok].reverse()) {
    for (const url of [...linksIn(m.text), ...linksIn(m.caption)]) {
      if (seen.has(url)) continue;
      seen.add(url);
      links.push({ url, m });
    }
  }
  const bytes = withMedia.reduce((n, m) => n + (m.media?.size ?? 0), 0);
  return { visual, photos, videos, docs, links, total: visual.length + docs.length + links.length, bytes };
}

export function fmtBytes(n: number) {
  if (n < 1024) return n ? `${n} B` : '0 B';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
