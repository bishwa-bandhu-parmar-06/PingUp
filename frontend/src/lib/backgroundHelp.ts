import * as SecureStore from 'expo-secure-store';
import { requireOptionalNativeModule } from 'expo';
import { showBackgroundHelp } from './backgroundHelpCore';

export * from './backgroundHelpCore';

interface Native {
  deviceMaker?(): string;
  isBackgroundRestricted?(): boolean;
  openAutostartSettings?(): boolean;
  openLockScreenPermissions?(): boolean;
  openSamsungBattery?(): boolean;
  openAppDetails?(): void;
}
const mod = requireOptionalNativeModule<Native>('PingUpNotify');
const KEY = 'pingup.bgHelp.hidden.v1';

const safe = <T,>(fn: () => T, fallback: T): T => {
  try { return fn(); } catch { return fallback; }
};

export const backgroundHelp = {
  maker: () => safe(() => mod?.deviceMaker?.() ?? '', ''),
  restricted: () => safe(() => !!mod?.isBackgroundRestricted?.(), false),
  hidden: () => safe(() => SecureStore.getItem(KEY) === '1', false),
  hide: () => safe(() => SecureStore.setItem(KEY, '1'), undefined),
  shouldShow: () => !!mod && showBackgroundHelp({ maker: backgroundHelp.maker(), restricted: backgroundHelp.restricted(), hidden: backgroundHelp.hidden() }),
  /** the maker's auto-start list; App info when there is none */
  openAutostart: () => safe(() => { if (!mod?.openAutostartSettings?.()) mod?.openAppDetails?.(); }, undefined),
  /** Xiaomi's Other permissions (Show on lock screen, pop-ups); App info when that screen isn't there */
  openLockScreen: () => safe(() => { if (!mod?.openLockScreenPermissions?.()) mod?.openAppDetails?.(); }, undefined),
  /** Samsung's Battery screen (Background usage limits › Never sleeping apps); App info when it isn't there */
  openSamsungBattery: () => safe(() => { if (!mod?.openSamsungBattery?.()) mod?.openAppDetails?.(); }, undefined),
  /** App info: Battery › Unrestricted is one tap from there */
  openBattery: () => safe(() => mod?.openAppDetails?.(), undefined),
};
