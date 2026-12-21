import { Directory, File, Paths } from 'expo-file-system';
import { photoFullUrl, type LibraryPhoto, type WallpaperChoice } from './wallpaper';

/**
 * A library photo, downloaded once when it is chosen (the store then keeps its own copy in PingUp's
 * Wallpapers folder). Returns the photo choice, or null when offline / the download fails.
 */
export async function downloadLibraryPhoto(p: LibraryPhoto): Promise<WallpaperChoice | null> {
  try {
    const dir = new Directory(Paths.cache, 'wallpaper-downloads');
    if (!dir.exists) dir.create({ intermediates: true });
    const dest = new File(dir, `picsum-${p.picsum}.jpg`);
    if (!dest.exists) await File.downloadFileAsync(photoFullUrl(p), dest);
    return { kind: 'photo', uri: dest.uri, label: p.label };
  } catch {
    return null;
  }
}
