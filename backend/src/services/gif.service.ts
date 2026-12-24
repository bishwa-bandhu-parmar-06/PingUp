import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AppContext } from '../context.js';
import { AppError, badRequest, notFound, unavailable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/** GIF / sticker search through this server: the provider sees the server's address, never a phone's, and the
 *  app downloads every file through /gifs/media so nobody it talks to learns what was picked or who picked it. */

export interface GifFile { url: string; mime: 'video/mp4' | 'image/webp' | 'image/gif'; width: number; height: number }
export interface GifItem { id: string; title: string; preview: GifFile; file: GifFile }
export interface GifPage { items: GifItem[]; next: string | null }
type Kind = 'gifs' | 'stickers';
/** a parsed item before its files are checked */
type RawItem = { id: string; title: string; preview?: GifFile; file?: GifFile };

/** swapped in tests */
export const gifDeps: { fetch: typeof fetch } = { fetch: (...a) => fetch(...a) };

const CACHE_MS = 10 * 60_000;
const CACHE_MAX = 500;
const cache = new Map<string, { at: number; page: GifPage }>();
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 8_000;
/** provider file hosts the media proxy may fetch from */
const HOSTS: Record<'giphy' | 'klipy', RegExp> = {
  giphy: /^(media\d*|i)\.giphy\.com$/,
  klipy: /^([a-z0-9-]+\.)*klipy\.com$/,
};

const signKey = (ctx: AppContext) => `${ctx.config.storage.localSecret}:gifs`;
const sig = (ctx: AppContext, url: string) => createHmac('sha256', signKey(ctx)).update(url).digest('base64url').slice(0, 32);
/** Provider file URL → this server's proxy path (signed, so it can't be used as an open proxy). */
export const proxied = (ctx: AppContext, url: string) => `/api/v1/gifs/media/${Buffer.from(url).toString('base64url')}.${sig(ctx, url)}`;
export function unsign(ctx: AppContext, token: string): string | null {
  const [b, s] = token.split('.');
  if (!b || !s || b.length > 2048) return null;
  const url = Buffer.from(b, 'base64url').toString('utf8');
  const want = Buffer.from(sig(ctx, url));
  const got = Buffer.from(s);
  return want.length === got.length && timingSafeEqual(want, got) ? url : null;
}

const allowedFile = (provider: 'giphy' | 'klipy', raw: string) => {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.port && HOSTS[provider].test(u.hostname);
  } catch {
    return false;
  }
};
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN);
const dim = (v: unknown) => { const n = Math.round(num(v)); return Number.isFinite(n) && n > 0 && n < 5000 ? n : 0; };

/** GIPHY → items: an MP4 for GIFs (smaller than .gif), animated WebP for stickers (keeps transparency). */
export function parseGiphy(json: unknown, kind: Kind): { items: RawItem[]; offset: number; total: number } {
  const j = json as { data?: unknown[]; pagination?: { offset?: number; count?: number; total_count?: number } };
  const items = (Array.isArray(j?.data) ? j.data : []).map((raw) => {
    const d = raw as { id?: unknown; title?: unknown; images?: Record<string, Record<string, unknown>> };
    const fw = d.images?.fixed_width ?? {};
    const small = d.images?.fixed_width_small ?? fw;
    const preview: GifFile | undefined = typeof small.webp === 'string'
      ? { url: small.webp, mime: 'image/webp', width: dim(small.width), height: dim(small.height) }
      : typeof small.url === 'string' ? { url: small.url, mime: 'image/gif', width: dim(small.width), height: dim(small.height) } : undefined;
    const file: GifFile | undefined = kind === 'gifs'
      ? (typeof fw.mp4 === 'string' ? { url: fw.mp4, mime: 'video/mp4', width: dim(fw.width), height: dim(fw.height) } : undefined)
      : (typeof fw.webp === 'string' ? { url: fw.webp, mime: 'image/webp', width: dim(fw.width), height: dim(fw.height) } : undefined);
    return { id: String(d.id ?? ''), title: typeof d.title === 'string' ? d.title.slice(0, 100) : '', preview, file };
  });
  const p = j?.pagination ?? {};
  return { items, offset: (p.offset ?? 0) + (p.count ?? items.length), total: p.total_count ?? 0 };
}

/** Klipy (Tenor's successor) → items. Sizes hd/md/sm/xs, each with gif / webp / mp4. */
export function parseKlipy(json: unknown, kind: Kind): { items: RawItem[]; hasNext: boolean } {
  const j = json as { data?: { data?: unknown[]; has_next?: boolean } };
  const list = Array.isArray(j?.data?.data) ? j.data.data : [];
  const pick = (sizes: Record<string, Record<string, Record<string, unknown>>> | undefined, size: string, fmt: 'mp4' | 'webp' | 'gif'): GifFile | undefined => {
    const f = sizes?.[size]?.[fmt];
    return f && typeof f.url === 'string' ? { url: f.url, mime: fmt === 'mp4' ? 'video/mp4' : fmt === 'webp' ? 'image/webp' : 'image/gif', width: dim(f.width), height: dim(f.height) } : undefined;
  };
  const items = list.map((raw) => {
    const d = raw as { id?: unknown; slug?: unknown; title?: unknown; file?: Record<string, Record<string, Record<string, unknown>>>; files?: Record<string, Record<string, Record<string, unknown>>> };
    const sizes = d.file ?? d.files;
    const preview = pick(sizes, 'sm', 'webp') ?? pick(sizes, 'xs', 'webp') ?? pick(sizes, 'sm', 'gif');
    const file = kind === 'gifs' ? pick(sizes, 'md', 'mp4') ?? pick(sizes, 'sm', 'mp4') : pick(sizes, 'md', 'webp') ?? pick(sizes, 'sm', 'webp');
    return { id: String(d.slug ?? d.id ?? ''), title: typeof d.title === 'string' ? d.title.slice(0, 100) : '', preview, file };
  });
  return { items, hasNext: !!j?.data?.has_next };
}

async function providerGet(url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await gifDeps.fetch(url, { signal: ctrl.signal, redirect: 'error', headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`provider_${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

const PER_PAGE = 24;

/** Search (or trending when `q` is empty). Content is limited to G/PG on both providers. */
export async function searchGifs(ctx: AppContext, opts: { q: string; kind: Kind; pos?: string; locale?: string }): Promise<GifPage> {
  const cfg = ctx.config.gifs;
  if (!cfg) throw notFound('GIF search');
  const q = opts.q.trim().slice(0, 50);
  const pos = Math.max(0, Math.min(Number(opts.pos ?? 0) || 0, 4999));
  const key = `${cfg.provider}|${opts.kind}|${q.toLowerCase()}|${pos}|${opts.locale ?? ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.page;
  let page: GifPage;
  try {
    if (cfg.provider === 'giphy') {
      const params = new URLSearchParams({ api_key: cfg.apiKey, limit: String(PER_PAGE), offset: String(pos), rating: 'pg', bundle: 'messaging_non_clips' });
      if (q) params.set('q', q);
      if (opts.locale) params.set('lang', opts.locale.slice(0, 2));
      const r = parseGiphy(await providerGet(`https://api.giphy.com/v1/${opts.kind}/${q ? 'search' : 'trending'}?${params}`), opts.kind);
      page = { items: finish(ctx, cfg.provider, r.items), next: r.offset < Math.min(r.total, 4999) && r.items.length ? String(r.offset) : null };
    } else {
      const p = pos || 1;
      const params = new URLSearchParams({ page: String(p), per_page: String(PER_PAGE), content_filter: 'medium', rating: 'pg', customer_id: 'pingup-proxy' });
      if (q) params.set('q', q);
      if (opts.locale) params.set('locale', opts.locale);
      const r = parseKlipy(await providerGet(`https://api.klipy.com/api/v1/${encodeURIComponent(cfg.apiKey)}/${opts.kind}/${q ? 'search' : 'trending'}?${params}`), opts.kind);
      page = { items: finish(ctx, cfg.provider, r.items), next: r.hasNext ? String(p + 1) : null };
    }
  } catch (e) {
    // the key never reaches a log line (it may be inside the URL)
    logger.warn('gif provider failed', { provider: cfg.provider, err: (e as Error).name });
    throw unavailable('gifs_unavailable', 'GIF search isn’t available right now');
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), page });
  return page;
}

/** Keep items with both files on an allowed host, and hand out proxy URLs only. */
function finish(ctx: AppContext, provider: 'giphy' | 'klipy', items: RawItem[]): GifItem[] {
  return items
    .filter((i): i is GifItem => !!i.id && !!i.preview && !!i.file && allowedFile(provider, i.preview.url) && allowedFile(provider, i.file.url))
    .map((i) => ({ ...i, preview: { ...i.preview, url: proxied(ctx, i.preview.url) }, file: { ...i.file, url: proxied(ctx, i.file.url) } }));
}

/** Fetch one provider file for the phone: signed URL, allowed host, image / MP4 only, at most 8 MB. */
export async function fetchGifMedia(ctx: AppContext, token: string): Promise<{ bytes: Buffer; mime: string }> {
  const cfg = ctx.config.gifs;
  if (!cfg) throw notFound('GIF search');
  const url = unsign(ctx, token);
  if (!url || !allowedFile(cfg.provider, url)) throw badRequest('bad_gif', 'Unknown GIF');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS * 2);
  try {
    const r = await gifDeps.fetch(url, { signal: ctrl.signal, redirect: 'error' });
    if (!r.ok || !r.body) throw unavailable('gifs_unavailable', 'Couldn’t load this GIF');
    const mime = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!['video/mp4', 'image/webp', 'image/gif'].includes(mime)) throw unavailable('gifs_unavailable', 'Couldn’t load this GIF');
    if (Number(r.headers.get('content-length') ?? 0) > MAX_FILE_BYTES) throw new AppError(413, 'gif_too_large', 'This GIF is too large');
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_FILE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AppError(413, 'gif_too_large', 'This GIF is too large');
      }
      chunks.push(value);
    }
    return { bytes: Buffer.concat(chunks), mime };
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw unavailable('gifs_unavailable', 'Couldn’t load this GIF');
  } finally {
    clearTimeout(t);
  }
}

/** tests: forget cached pages */
export const clearGifCache = () => cache.clear();
