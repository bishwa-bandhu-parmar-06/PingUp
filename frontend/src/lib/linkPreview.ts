/** Link previews made on the sender's phone: the page is fetched here, and the card travels inside the encrypted
 *  message, so the receiver never contacts the site. Pure parts (unit-tested); lib/linkPreviewFetch.ts binds them. */
import type { LinkPreview } from '@/data/types';

export const PREVIEW_LIMITS = { title: 200, description: 300, siteName: 80, url: 2048, image: 16_000 } as const;
export const MAX_HTML_BYTES = 512 * 1024;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_REDIRECTS = 3;
export const FETCH_TIMEOUT_MS = 6_000;

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/i;
/** The first link in a message (trailing punctuation dropped), or null. Only https links get a card. */
export function firstUrl(text: string): string | null {
  const m = text.match(URL_RE);
  if (!m) return null;
  let u = m[0].replace(/[.,;:!?)\]}'"»”’]+$/, '');
  // keep a closing bracket that belongs to the URL, e.g. wiki links "…_(film)"
  if (m[0].length > u.length && /\(/.test(u) && m[0][u.length] === ')') u += ')';
  return u;
}

const LOCAL_SUFFIX = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|home\.arpa|localdomain|test|invalid|example|onion)$/i;
/** dotted / single-number / hex forms browsers read as IPv4 (127.1, 2130706433, 0x7f.0.0.1) */
const IPV4ISH = /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/i;

/** Safe to fetch from the phone: https on the default port, a public-looking host name (no IP addresses, no
 *  LAN / local names), no credentials. Returns the parsed URL or null. */
export function safeUrl(raw: string): URL | null {
  if (typeof raw !== 'string' || raw.length > PREVIEW_LIMITS.url) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (u.port && u.port !== '443') return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.startsWith('[') || host.includes(':') || IPV4ISH.test(host)) return null;
  if (!host.includes('.') || LOCAL_SUFFIX.test(host)) return null;
  if (!/^[a-z0-9.-]+$/.test(host) || host.split('.').some((l) => !l || l.length > 63 || l.startsWith('-') || l.endsWith('-'))) return null;
  return u;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}
/** visible text only: no control / bidi-override characters, one line, clipped */
export function cleanText(s: string | undefined, max: number): string | undefined {
  if (!s) return undefined;
  const t = decodeEntities(s).replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  return Array.from(t).length > max ? `${Array.from(t).slice(0, max - 1).join('').trimEnd()}…` : t;
}

/** attributes of one tag, lower-cased names */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  for (let m = re.exec(tag); m; m = re.exec(tag)) out[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
  return out;
}

export interface ParsedPage { title?: string; description?: string; siteName?: string; imageUrl?: string }
/** og: / twitter: / <title> / meta description from a page's head. Never executes anything. */
export function parsePage(html: string, pageUrl: string): ParsedPage {
  const head = html.slice(0, MAX_HTML_BYTES).replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  const meta: Record<string, string> = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase();
    if (key && a.content !== undefined && meta[key] === undefined) meta[key] = a.content;
  }
  const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = cleanText(meta['og:title'] ?? meta['twitter:title'] ?? titleTag, PREVIEW_LIMITS.title);
  const description = cleanText(meta['og:description'] ?? meta['twitter:description'] ?? meta.description, PREVIEW_LIMITS.description);
  const siteName = cleanText(meta['og:site_name'], PREVIEW_LIMITS.siteName);
  const rawImage = meta['og:image:secure_url'] ?? meta['og:image'] ?? meta['og:image:url'] ?? meta['twitter:image'] ?? meta['twitter:image:src'];
  let imageUrl: string | undefined;
  if (rawImage) {
    try {
      const abs = new URL(decodeEntities(rawImage.trim()), pageUrl).toString();
      if (safeUrl(abs)) imageUrl = abs;
    } catch { /* no image */ }
  }
  return { title, description, siteName, imageUrl };
}

const URL_ALL = new RegExp(URL_RE.source, 'gi');
/** origin + path of a link, for comparing ("https://Example.org/a/" = "https://example.org/a") */
function linkKey(raw: string): string | null {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}
/** Is `url` one of the links written in `text`? (a card for a link the text doesn't show is a spoof) */
export function linkInText(url: string, text: string): boolean {
  const want = linkKey(url);
  if (!want) return false;
  for (const m of text.matchAll(URL_ALL)) {
    const u = firstUrl(m[0]);
    if (u && linkKey(u) === want) return true;
  }
  return false;
}

/** What a received message may carry (anything else is dropped). With `text` (receiving), the card's link must be
 *  one the message shows, or the card is dropped. */
export function cleanPreview(v: unknown, text?: string): LinkPreview | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  if (typeof p.url !== 'string' || !safeUrl(p.url)) return null;
  if (text !== undefined && !linkInText(p.url, text)) return null;
  const str = (x: unknown, max: number) => (typeof x === 'string' ? cleanText(x, max) : undefined);
  const image = typeof p.image === 'string' && p.image.length <= PREVIEW_LIMITS.image && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.image) ? p.image : undefined;
  const out: LinkPreview = { url: p.url };
  const title = str(p.title, PREVIEW_LIMITS.title);
  const description = str(p.description, PREVIEW_LIMITS.description);
  const siteName = str(p.siteName, PREVIEW_LIMITS.siteName);
  if (title) out.title = title;
  if (description) out.description = description;
  if (siteName) out.siteName = siteName;
  if (image) out.image = image;
  return out.title || out.description || out.image ? out : null;
}

/** The display host ("www." dropped). */
export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/* ------------------------------ fetching (platform pieces injected) ------------------------------ */
export interface FetchLike {
  (url: string, init: { redirect: 'manual'; credentials: 'omit'; headers: Record<string, string>; signal: AbortSignal }): Promise<{
    status: number;
    headers: { get(name: string): string | null };
    body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
  }>;
}
export interface PreviewDeps {
  fetch: FetchLike;
  /** image bytes → small JPEG data URI (null when it can't be made small enough) */
  thumbnail?: (bytes: Uint8Array, mime: string) => Promise<string | null>;
  now?: () => number;
}

/** GET with manual redirects (at most 3, each re-checked), a byte cap and a time limit. */
async function fetchCapped(deps: PreviewDeps, start: string, accept: string, maxBytes: number, signal: AbortSignal): Promise<{ url: string; mime: string; bytes: Uint8Array } | null> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!safeUrl(url)) return null;
    const r = await deps.fetch(url, { redirect: 'manual', credentials: 'omit', headers: { accept, 'accept-language': 'en' }, signal });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      void r.body?.getReader().cancel().catch(() => undefined);
      if (!loc) return null;
      url = new URL(loc, url).toString();
      continue;
    }
    if (r.status !== 200 || !r.body) return null;
    const mime = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (Number(r.headers.get('content-length') ?? 0) > maxBytes) {
      void r.body.getReader().cancel().catch(() => undefined);
      return null;
    }
    const reader = r.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        // a page's head is enough: keep what came; an image must be whole
        if (accept.startsWith('image')) return null;
        parts.push(value.subarray(0, value.length - (size - maxBytes)));
        size = maxBytes;
        break;
      }
      parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { bytes.set(p, at); at += p.length; }
    return { url, mime, bytes };
  }
  return null;
}

const utf8 = (b: Uint8Array) => {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(b);
  } catch {
    return String.fromCharCode(...b.subarray(0, 65_536));
  }
};

/** Make the card for a link, or null (unsafe link, not a web page, nothing to show, too slow). */
export async function buildPreview(url: string, deps: PreviewDeps, outer?: AbortSignal): Promise<LinkPreview | null> {
  if (!safeUrl(url)) return null;
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  outer?.addEventListener('abort', stop);
  const timer = setTimeout(stop, FETCH_TIMEOUT_MS);
  try {
    const page = await fetchCapped(deps, url, 'text/html,application/xhtml+xml', MAX_HTML_BYTES, ctrl.signal);
    if (!page || !/^(text\/html|application\/xhtml\+xml)$/.test(page.mime)) return null;
    const parsed = parsePage(utf8(page.bytes), page.url);
    let image: string | undefined;
    if (parsed.imageUrl && deps.thumbnail) {
      const img = await fetchCapped(deps, parsed.imageUrl, 'image/*', MAX_IMAGE_BYTES, ctrl.signal).catch(() => null);
      if (img && /^image\/(jpeg|png|webp|gif)$/.test(img.mime)) image = (await deps.thumbnail(img.bytes, img.mime).catch(() => null)) ?? undefined;
    }
    return cleanPreview({ url, title: parsed.title, description: parsed.description, siteName: parsed.siteName, image });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', stop);
  }
}
