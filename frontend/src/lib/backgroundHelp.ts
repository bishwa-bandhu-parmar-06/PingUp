import * as SecureStore from 'expo-secure-store';
import { requireOptionalNativeModule } from 'expo';
import { showBackgroundHelp } from './backgroundHelpCore';

export * from './backgroundHelpCore';

interface Native {
  deviceMaker?(): string;
  isBackgroundRestricted?(): boolean;
  openAutostartSettings?(): boolean;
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
  /** App info: Battery › Unrestricted is one tap from there */
  openBattery: () => safe(() => mod?.openAppDetails?.(), undefined),
};
