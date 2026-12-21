import ICONS_JSON from '../../assets/app-icons/icons.json';

/** PingUp's launcher icons (same list as the native build: assets/app-icons/icons.json). Pure. */
export interface AppIconDef { id: string; label: string; bg: readonly [string, string]; fg: string; dot: string }
export const APP_ICONS = ICONS_JSON as unknown as readonly AppIconDef[];
export const DEFAULT_ICON = 'classic';
export const iconById = (id: string) => APP_ICONS.find((i) => i.id === id) ?? APP_ICONS[0];
export const isAppIcon = (id: unknown): id is string => typeof id === 'string' && APP_ICONS.some((i) => i.id === id);
