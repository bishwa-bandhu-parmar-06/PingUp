/** PingUp colour tokens — mirrors the design system in pingup-design.html. Token names match the Figma variable
 *  names (color/bg, color/surface, ...). */
import { readableOn, resolvePalette, type Palette } from './palettes';

/** The live colour tokens. Never copy a token into a module-level constant — read it at render. */
export const colors: Palette = { ...resolvePalette('dark', 'maroon') };
export function applyPalette(p: Palette) {
  Object.assign(colors, p);
}

/** Read-receipt colour options (user-selectable in Settings › Chats). */
export const readTickColors = {
  get cyan(): string { return colors.tickReadCyan; },
  get rose(): string { return colors.tickReadRose; },
};
export type ReadTickColor = keyof typeof readTickColors;

/** Brand gradients */
export const gradients = {
  brand: ['#B12A55', '#5C162B'] as const,
  glow: ['rgba(139,30,63,0.55)', 'rgba(139,30,63,0)'] as const,
};

/** Per-member name colours in group chats */
export const memberColors = ['#22D3EE', '#A78BFA', '#FBBF24', '#34D399', '#2DD4BF', '#E879F9', '#60A5FA', '#FB923C'];
/** One person's name colour, darkened or lightened until it reads well on the bubble. */
export const memberNameColor = (id: string, bg: string) =>
  readableOn(memberColors[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % memberColors.length], bg, 4.5);

/** Chat wallpapers (doodle, presets, photo) live in src/lib/wallpaper.ts. */
