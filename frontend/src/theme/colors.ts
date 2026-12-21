/**
 * PingUp colour tokens — mirrors the design system in pingup-design.html.
 * Token names match the Figma variable names (color/bg, color/surface, ...).
 */
import { resolvePalette, type Palette } from './palettes';

/**
 * The live colour tokens. Mutable on purpose: Settings › Appearance › App theme refills it (dark /
 * light / system + accent) via `applyPalette`, then the app re-renders from the root. Starts as
 * PingUp's dark maroon look. Never copy a token into a module-level constant — read it at render.
 */
export const colors: Palette = { ...resolvePalette('dark', 'maroon') };
export function applyPalette(p: Palette) {
  Object.assign(colors, p);
}

/** Read-receipt colour options (user-selectable in Settings › Chats). */
export const readTickColors = {
  cyan: '#38BDF8',
  rose: '#FB7185', // lighter rose: 4.9:1 on the sent bubble (#F43F5E was 3.6:1)
} as const;
export type ReadTickColor = keyof typeof readTickColors;

/** Brand gradients */
export const gradients = {
  brand: ['#B12A55', '#5C162B'] as const,
  glow: ['rgba(139,30,63,0.55)', 'rgba(139,30,63,0)'] as const,
};

/** Per-member name colours in group chats */
export const memberColors = ['#22D3EE', '#A78BFA', '#FBBF24', '#34D399', '#2DD4BF', '#E879F9', '#60A5FA', '#FB923C'];

/** Chat wallpapers (doodle, presets, photo) live in src/lib/wallpaper.ts. */
