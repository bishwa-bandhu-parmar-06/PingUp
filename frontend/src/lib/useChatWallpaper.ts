import { useSyncExternalStore } from 'react';
import { resolveWallpaper, wallpaperScheme, type WallpaperScheme, type WallpaperSetting } from '@/lib/wallpaper';
import { wallpaperStore } from '@/lib/wallpaperStore';
import { useAppTheme } from '@/lib/appTheme';

/** The wallpaper to draw behind a chat (its override, else the global choice, else the doodle). */
export function useChatWallpaper(chatId?: string | null): {
  setting: WallpaperSetting;
  scheme: WallpaperScheme;
  global: WallpaperSetting | null | undefined;
  override: WallpaperSetting | null | undefined;
} {
  const { mode } = useAppTheme();
  const global = useSyncExternalStore(wallpaperStore.subscribe, wallpaperStore.getGlobal);
  const override = useSyncExternalStore(wallpaperStore.subscribe, () => (chatId ? wallpaperStore.getChat(chatId) : null));
  return { setting: resolveWallpaper(global, override), scheme: wallpaperScheme(mode), global, override };
}
