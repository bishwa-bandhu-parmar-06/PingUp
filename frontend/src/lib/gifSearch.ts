/** GIF and sticker search through PingUp's server (the provider never sees this phone, its IP or its account).
 *  The picked file is downloaded through the same proxy and then sent like any photo / video: encrypted. */
import { File, Paths } from 'expo-file-system';
import { api, API_URL, isApiConfigured } from '@/services/api';

export interface GifFile { url: string; mime: 'video/mp4' | 'image/webp' | 'image/gif'; width: number; height: number }
export interface GifItem { id: string; title: string; preview: GifFile; file: GifFile }
export interface GifPage { items: GifItem[]; next: string | null }
export type GifKind = 'gifs' | 'stickers';

let config: Promise<{ enabled: boolean; provider: string | null }> | null = null;
/** Is GIF search set up on the server? (no key there = the GIF tab stays hidden) */
export function gifConfig(): Promise<{ enabled: boolean; provider: string | null }> {
  if (!isApiConfigured) return Promise.resolve({ enabled: false, provider: null });
  return (config ??= api.request<{ enabled: boolean; provider: string | null }>('/gifs/config').catch(() => {
    config = null; // try again next time
    return { enabled: false, provider: null };
  }));
}

/** Only server proxy paths are used, never a provider address. */
export const proxyUrl = (path: string) => (/^\/api\/v1\/gifs\/media\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(path) ? API_URL.replace(/\/+$/, '') + path : null);

export function searchGifs(q: string, kind: GifKind, pos?: string | null): Promise<GifPage> {
  return api.request<GifPage>('/gifs/search', { query: { q: q.trim().slice(0, 100), kind, pos: pos ?? undefined } });
}

/** headers for showing proxied previews */
export async function gifHeaders(): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await api.getAccessToken()}` };
}

/** Download the chosen file to this phone's cache (through the proxy). */
export async function downloadGif(item: GifItem): Promise<{ uri: string; mimeType: string; width: number; height: number }> {
  const url = proxyUrl(item.file.url);
  if (!url) throw new Error('bad_gif_url');
  const ext = item.file.mime === 'video/mp4' ? 'mp4' : item.file.mime === 'image/webp' ? 'webp' : 'gif';
  const dest = new File(Paths.cache, `gif-${item.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}-${Date.now().toString(36)}.${ext}`);
  const f = await File.downloadFileAsync(url, dest, { headers: await gifHeaders(), idempotent: true });
  return { uri: f.uri, mimeType: item.file.mime, width: item.file.width, height: item.file.height };
}
