import { AppError, badRequest, unavailable } from '../utils/errors.js';

/** Google's Noto Animated Emoji (CC BY 4.0); phones get them through us, so Google never sees who views them */
const BASE = 'https://fonts.gstatic.com/s/e/notoemoji/latest/';
const MAX_BYTES = 600_000;
const TIMEOUT_MS = 8_000;
const KEEP = 150;
/** one emoji's code points, lower-case hex joined by "_" (as Google names them), e.g. 1f602 or 1f642_200d_2195_fe0f */
export const EMOJI_CODE = /^[0-9a-f]{2,5}(?:_[0-9a-f]{2,5}){0,7}$/;

export const emojiDeps: { fetch: typeof fetch } = { fetch: (...a) => fetch(...a) };
const cache = new Map<string, Buffer>();
const missing = new Set<string>();
export const clearEmojiCache = () => { cache.clear(); missing.clear(); };

/** the Lottie animation for one emoji, or a 404 when Google has none for it */
export async function animatedEmoji(code: string): Promise<Buffer> {
  if (!EMOJI_CODE.test(code)) throw badRequest('bad_emoji', 'Unknown emoji');
  const hit = cache.get(code);
  if (hit) {
    cache.delete(code);
    cache.set(code, hit); // most recently used last
    return hit;
  }
  if (missing.has(code)) throw new AppError(404, 'no_animation', 'No animation for this emoji');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await emojiDeps.fetch(`${BASE}${code}/lottie.json`, { signal: ctrl.signal, redirect: 'error' });
    if (r.status === 404) {
      if (missing.size > 2000) missing.clear();
      missing.add(code);
      throw new AppError(404, 'no_animation', 'No animation for this emoji');
    }
    const mime = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!r.ok || mime !== 'application/json') throw unavailable('emoji_unavailable', 'Couldn’t load this emoji');
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length > MAX_BYTES) throw unavailable('emoji_unavailable', 'Couldn’t load this emoji');
    JSON.parse(bytes.toString('utf8')); // only well-formed animations are passed on
    cache.set(code, bytes);
    if (cache.size > KEEP) cache.delete(cache.keys().next().value!);
    return bytes;
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw unavailable('emoji_unavailable', 'Couldn’t load this emoji');
  } finally {
    clearTimeout(timer);
  }
}
