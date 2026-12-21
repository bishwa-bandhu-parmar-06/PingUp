import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { APP_ICONS, DEFAULT_ICON, isAppIcon } from './appIconsCore';

export * from './appIconsCore';

/**
 * Settings › Appearance › App icon. The choice shows at once in PingUp; the home-screen icon changes
 * when you leave the app (switching while it is open can make some launchers close it).
 * Needs a build that includes modules/pingup-app-icon + plugins/withAppIcons.js.
 */
interface NativeAppIcon { getIcon(ids: string[]): string; setIcon(id: string, ids: string[]): boolean }
const native = requireOptionalNativeModule<NativeAppIcon>('PingUpAppIcon');
const IDS = APP_ICONS.map((i) => i.id);
const KEY = 'pingup.appIcon.v1';

function initial(): string {
  try {
    const n = native?.getIcon(IDS);
    if (isAppIcon(n)) return n;
  } catch { /* fall through */ }
  try {
    const saved = SecureStore.getItem(KEY);
    return isAppIcon(saved) ? saved : DEFAULT_ICON;
  } catch {
    return DEFAULT_ICON;
  }
}

let current = initial();
let pending: string | null = null;
const subs = new Set<() => void>();

AppState.addEventListener('change', (s) => {
  if (s !== 'background' || !pending || !native) return;
  try { native.setIcon(pending, IDS); pending = null; } catch { /* try again next time */ }
});

export const appIcon = {
  /** false on a build made before App icons existed */
  available: !!native,
  get: () => current,
  set(id: string): boolean {
    if (!isAppIcon(id) || !native) return false;
    current = id;
    pending = id;
    try { SecureStore.setItem(KEY, id); } catch { /* ok */ }
    subs.forEach((f) => f());
    return true;
  },
  reset: () => appIcon.set(DEFAULT_ICON),
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export const useAppIcon = () => useSyncExternalStore(appIcon.subscribe, appIcon.get);
