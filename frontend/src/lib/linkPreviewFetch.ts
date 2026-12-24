/** Phone side of link previews: expo/fetch (manual redirects, streamed with a cap, no cookies) and a tiny JPEG. */
import { useSyncExternalStore } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { fetch as expoFetch } from 'expo/fetch';
import { File, Paths } from 'expo-file-system';
import type { LinkPreview } from '@/data/types';
import { getCatalog } from '@/lib/storage/expo';
import { buildPreview, PREVIEW_LIMITS, type FetchLike } from './linkPreview';

/* Settings › Privacy › Generate link previews (this phone only, on by default) */
const KEY = 'linkPreviews.v1';
let enabled = true;
let loaded = false;
const subs = new Set<() => void>();
function load() {
  if (loaded) return;
  loaded = true;
  void getCatalog()?.getPref(KEY).then((v) => {
    if (v === '0') { enabled = false; subs.forEach((f) => f()); }
  }).catch(() => undefined);
}
export const linkPreviewSetting = {
  get: () => { load(); return enabled; },
  set(on: boolean) {
    enabled = on;
    void getCatalog()?.setPref(KEY, on ? '1' : '0').catch(() => undefined);
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) { load(); subs.add(f); return () => { subs.delete(f); }; },
};
export const useLinkPreviewsOn = () => useSyncExternalStore(linkPreviewSetting.subscribe, linkPreviewSetting.get);

type Manip = typeof import('expo-image-manipulator');
let manip: Manip | null | undefined;
function manipulator(): Manip | null {
  if (manip === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      manip = requireOptionalNativeModule('ExpoImageManipulator') ? (require('expo-image-manipulator') as Manip) : null;
    } catch {
      manip = null;
    }
  }
  return manip;
}

/** Image bytes → a JPEG data URI small enough to ride inside the message (≤ 16 000 characters). */
async function thumbnail(bytes: Uint8Array, mime: string): Promise<string | null> {
  const lib = manipulator();
  if (!lib) return null;
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
  const tmp = new File(Paths.cache, `lp-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.${ext}`);
  try {
    tmp.create();
    tmp.write(bytes);
    for (const [width, compress] of [[240, 0.6], [160, 0.5], [120, 0.4]] as const) {
      const ctx = lib.ImageManipulator.manipulate(tmp.uri);
      ctx.resize({ width });
      const ref = await ctx.renderAsync();
      const out = await ref.saveAsync({ format: lib.SaveFormat.JPEG, compress, base64: true });
      try { new File(out.uri).delete(); } catch { /* cache */ }
      const uri = out.base64 ? `data:image/jpeg;base64,${out.base64}` : '';
      if (uri && uri.length <= PREVIEW_LIMITS.image) return uri;
    }
    return null;
  } catch {
    return null;
  } finally {
    try { if (tmp.exists) tmp.delete(); } catch { /* cache */ }
  }
}

/** The card for this link (null = none). The site sees this phone's IP address, like opening the link. */
export function fetchLinkPreview(url: string, signal?: AbortSignal): Promise<LinkPreview | null> {
  return buildPreview(url, { fetch: expoFetch as unknown as FetchLike, thumbnail }, signal);
}
