/**
 * The saved chat wallpaper: one global choice plus an optional override per chat, kept in this phone's
 * local SQLite prefs (`wallpaper:global`, `wallpaper:chat:<id>`). Observable, so every screen showing a
 * wallpaper updates the moment it changes. Custom photos are copied into PingUp's private
 * `Wallpapers/` folder when applied (so a picked photo survives the gallery / cache being cleared) and
 * deleted again once nothing uses them.
 *
 * `setPhotoWallpaper` is the entry point for "Set as › Wallpaper" in the photo viewer.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { getCatalog } from '@/lib/storage/expo';
import { orphanedPhoto, parseWallpaper, PHOTO_DIM, serializeWallpaper, type WallpaperSetting } from '@/lib/wallpaper';

type Listener = () => void;
const listeners = new Set<Listener>();
const changed = () => listeners.forEach((f) => f());

const GLOBAL_KEY = 'wallpaper:global';
const chatKey = (chatId: string) => `wallpaper:chat:${chatId}`;
/** older builds: a bare file:// per chat ("Set as › Wallpaper") */
const legacyKey = (chatId: string) => `chatWallpaper:${chatId}`;

/** undefined = not loaded yet; null = not set */
let globalWall: WallpaperSetting | null | undefined;
let globalLoading = false;
const chatWalls = new Map<string, WallpaperSetting | null>();
const chatLoading = new Set<string>();

const exists = (s: WallpaperSetting | null) => {
  if (s?.choice.kind !== 'photo') return s;
  try { return new File(s.choice.uri).exists ? s : null; } catch { return null; }
};

async function loadGlobal() {
  if (globalLoading) return;
  globalLoading = true;
  try {
    globalWall = exists(parseWallpaper(await getCatalog().getPref(GLOBAL_KEY)));
  } catch {
    globalWall = null;
  }
  changed();
}

async function loadChat(chatId: string) {
  if (chatLoading.has(chatId)) return;
  chatLoading.add(chatId);
  let value: WallpaperSetting | null = null;
  try {
    const catalog = getCatalog();
    value = parseWallpaper(await catalog.getPref(chatKey(chatId)));
    if (!value) {
      const legacy = await catalog.getPref(legacyKey(chatId));
      if (legacy && legacy.startsWith('file://')) {
        value = { choice: { kind: 'photo', uri: legacy }, dim: PHOTO_DIM };
        await catalog.setPref(chatKey(chatId), serializeWallpaper(value));
        await catalog.setPref(legacyKey(chatId), '');
      }
    }
    value = exists(value);
  } catch {
    value = null;
  } finally {
    chatLoading.delete(chatId);
  }
  if (!chatWalls.has(chatId)) {
    chatWalls.set(chatId, value);
    changed();
  }
}

function wallpaperDir() {
  const dir = new Directory(Paths.document, 'PingUp', 'Wallpapers');
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

/** A picked photo (cache / gallery uri) → a copy in PingUp's Wallpapers folder; already-saved ones pass through. */
async function persistPhoto(s: WallpaperSetting, scope: string): Promise<WallpaperSetting> {
  if (s.choice.kind !== 'photo') return s;
  const dir = wallpaperDir();
  if (s.choice.uri.startsWith(dir.uri)) return s;
  const dest = new File(dir, `${scope.replace(/[^\w-]/g, '_')}-${Date.now()}.jpg`);
  await new File(s.choice.uri).copy(dest);
  return { ...s, choice: { kind: 'photo', uri: dest.uri } };
}

function photosInUse(): string[] {
  const all = [globalWall, ...chatWalls.values()];
  return all.flatMap((s) => (s?.choice.kind === 'photo' ? [s.choice.uri] : []));
}

function dropIfOrphaned(prev: WallpaperSetting | null | undefined, next: WallpaperSetting | null) {
  const uri = orphanedPhoto(prev, next, photosInUse());
  if (uri && uri.startsWith(wallpaperDir().uri)) try { new File(uri).delete(); } catch { /* already gone */ }
}

export const wallpaperStore = {
  subscribe(fn: Listener) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  /** the global choice; undefined until loaded (the store then notifies) */
  getGlobal(): WallpaperSetting | null | undefined {
    if (globalWall === undefined) void loadGlobal();
    return globalWall;
  },
  /** this chat's own override; null = follows the global choice; undefined while loading */
  getChat(chatId: string): WallpaperSetting | null | undefined {
    if (!chatWalls.has(chatId)) void loadChat(chatId);
    return chatWalls.get(chatId);
  },
  async setGlobal(s: WallpaperSetting): Promise<boolean> {
    try {
      const next = await persistPhoto(s, 'global');
      const prev = globalWall;
      globalWall = next;
      changed();
      await getCatalog().setPref(GLOBAL_KEY, serializeWallpaper(next));
      dropIfOrphaned(prev, next);
      return true;
    } catch {
      return false;
    }
  },
  /** null removes the override (the chat follows the global wallpaper again) */
  async setChat(chatId: string, s: WallpaperSetting | null): Promise<boolean> {
    try {
      const next = s ? await persistPhoto(s, chatId) : null;
      const prev = chatWalls.get(chatId);
      chatWalls.set(chatId, next);
      changed();
      await getCatalog().setPref(chatKey(chatId), next ? serializeWallpaper(next) : '');
      dropIfOrphaned(prev, next);
      return true;
    } catch {
      return false;
    }
  },
};

/**
 * "Set as › Wallpaper" from the photo viewer (or anywhere else holding a local image): uses the photo
 * behind one chat, or behind every chat when no chat id is given.
 */
export function setPhotoWallpaper(sourceUri: string, chatId?: string | null, dim = PHOTO_DIM): Promise<boolean> {
  const s: WallpaperSetting = { choice: { kind: 'photo', uri: sourceUri }, dim };
  return chatId ? wallpaperStore.setChat(chatId, s) : wallpaperStore.setGlobal(s);
}
