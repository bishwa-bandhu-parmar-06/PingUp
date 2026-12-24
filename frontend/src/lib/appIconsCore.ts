import ICONS_JSON from '../../assets/app-icons/icons.json';
import { t, type TKey } from '@/i18n/core';

/** PingUp's launcher icons (same list as the native build: assets/app-icons/icons.json). Pure. */
export interface AppIconDef { id: string; label: string; bg: readonly [string, string]; fg: string; dot: string }
const NAMES: Record<string, TKey> = {
  classic: 'prefs.nameClassic', midnight: 'prefs.nameMidnight', light: 'prefs.nameLight', rose: 'prefs.nameRose', sunset: 'prefs.nameSunset',
  gold: 'prefs.nameGold', emerald: 'prefs.nameEmerald', ocean: 'prefs.nameOcean', violet: 'prefs.nameViolet', neon: 'prefs.nameNeon',
  mono: 'prefs.nameMono', inverse: 'prefs.nameInverse',
};
/** `label` follows the app language (the JSON name is the fallback) */
export const APP_ICONS: readonly AppIconDef[] = (ICONS_JSON as unknown as AppIconDef[]).map((i) => {
  const key = NAMES[i.id];
  return { ...i, get label() { return key ? t(key) : i.label; } };
});
export const DEFAULT_ICON = 'classic';
export const iconById = (id: string) => APP_ICONS.find((i) => i.id === id) ?? APP_ICONS[0];
export const isAppIcon = (id: unknown): id is string => typeof id === 'string' && APP_ICONS.some((i) => i.id === id);
