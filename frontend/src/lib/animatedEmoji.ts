import { Directory, File, Paths } from 'expo-file-system';
import { api, API_URL, isApiConfigured } from '@/services/api';

/** loaded animations (parsed Lottie), shared by every bubble showing the same emoji */
const loaded = new Map<string, object>();
const pending = new Map<string, Promise<object | null>>();
/** none for this emoji, or it failed: not asked again until the app restarts */
const failed = new Set<string>();
const dir = () => new Directory(Paths.cache, 'anim-emoji');

export const cachedAnimation = (code: string): object | null => loaded.get(code) ?? null;

/** the emoji's animation: from memory, then this phone's cache, then our server (once per emoji) */
export function loadAnimation(code: string): Promise<object | null> {
  const have = loaded.get(code);
  if (have) return Promise.resolve(have);
  if (failed.has(code) || !isApiConfigured) return Promise.resolve(null);
  let p = pending.get(code);
  if (!p) {
    p = fetchAnimation(code)
      .then((a) => { if (a) loaded.set(code, a); else failed.add(code); return a; })
      .catch(() => { failed.add(code); return null; })
      .finally(() => pending.delete(code));
    pending.set(code, p);
  }
  return p;
}

async function fetchAnimation(code: string): Promise<object | null> {
  const file = new File(dir(), `${code}.json`);
  if (file.exists) {
    try { return JSON.parse(await file.text()) as object; } catch { file.delete(); }
  }
  const r = await fetch(`${API_URL.replace(/\/+$/, '')}/api/v1/emoji/anim/${code}`, { headers: { Authorization: `Bearer ${await api.getAccessToken()}` } });
  if (!r.ok) return null;
  const text = await r.text();
  const anim = JSON.parse(text) as object;
  try {
    if (!dir().exists) dir().create({ intermediates: true });
    file.write(text);
  } catch { /* cache is optional */ }
  return anim;
}
