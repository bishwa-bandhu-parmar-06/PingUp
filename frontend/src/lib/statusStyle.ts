/**
 * Text status looks: backgrounds and typefaces. The server stores only the key (validators/status.ts →
 * STATUS_FONTS) and a `#rrggbb` colour, and every phone draws the text the same way from these.
 */
import type { TextStyle } from 'react-native';
import { fonts } from '@/theme';

/** Background colours, offered by the palette button (hex — the server validates `#rrggbb`). */
export const STATUS_BACKGROUNDS = [
  '#A6264C', '#8B1E3F', '#BE185D', '#DB2777', '#7C3AED', '#5B3FD9', '#1D4ED8', '#0369A1',
  '#0891B2', '#0E7C66', '#15803D', '#65A30D', '#CA8A04', '#C2410C', '#B91C1C', '#334155',
];

/** Keep in step with STATUS_FONTS in backend/src/validators/status.ts. */
export const STATUS_FONTS = ['bold', 'display', 'serif', 'mono', 'light'] as const;
export type StatusFont = (typeof STATUS_FONTS)[number];

const FONT_STYLE: Record<StatusFont, TextStyle> = {
  bold: { fontFamily: fonts.bold },
  display: { fontFamily: fonts.display, letterSpacing: -0.5 },
  serif: { fontFamily: 'serif' },
  mono: { fontFamily: 'monospace' },
  light: { fontFamily: fonts.regular },
};

export const isStatusFont = (v: unknown): v is StatusFont => typeof v === 'string' && (STATUS_FONTS as readonly string[]).includes(v);

/** How a text status's words are drawn (unknown / missing → the default bold). */
export const statusFontStyle = (font?: string | null): TextStyle => FONT_STYLE[isStatusFont(font) ? font : 'bold'];
