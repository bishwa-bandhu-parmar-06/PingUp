/** Text status looks: backgrounds, gradients, typefaces and alignment. The server stores only keys and `#rrggbb`
 *  colours (validators/status.ts), and every phone draws the text the same way from these. */
import type { TextStyle } from 'react-native';
import { fonts } from '@/theme';
import type { TKey } from '@/i18n/core';

/** Background colours, offered by the palette button (hex — the server validates `#rrggbb`). */
export const STATUS_BACKGROUNDS = [
  '#A6264C', '#8B1E3F', '#BE185D', '#DB2777', '#7C3AED', '#5B3FD9', '#1D4ED8', '#0369A1',
  '#0891B2', '#0E7C66', '#15803D', '#65A30D', '#CA8A04', '#C2410C', '#B91C1C', '#334155',
];

/** Keep in step with STATUS_FONTS in backend/src/validators/status.ts. */
export const STATUS_FONTS = ['bold', 'display', 'serif', 'mono', 'light', 'script'] as const;
export type StatusFont = (typeof STATUS_FONTS)[number];

const FONT_STYLE: Record<StatusFont, TextStyle> = {
  bold: { fontFamily: fonts.bold },
  display: { fontFamily: fonts.display, letterSpacing: -0.5 },
  serif: { fontFamily: 'serif' },
  mono: { fontFamily: 'monospace' },
  light: { fontFamily: fonts.regular },
  // Android's built-in handwriting face (no extra font file)
  script: { fontFamily: 'cursive' },
};

export const isStatusFont = (v: unknown): v is StatusFont => typeof v === 'string' && (STATUS_FONTS as readonly string[]).includes(v);

/** How a text status's words are drawn (unknown / missing → the default bold). */
export const statusFontStyle = (font?: string | null): TextStyle => FONT_STYLE[isStatusFont(font) ? font : 'bold'];

/** Translation keys (translate at render: t(STATUS_FONT_LABEL[f])). */
export const STATUS_FONT_LABEL: Record<StatusFont, TKey> = {
  bold: 'status.fontBold', display: 'status.fontDisplay', serif: 'status.fontSerif', mono: 'status.fontMono', light: 'status.fontLight', script: 'status.fontScript',
};

/** Two-colour backgrounds; the first colour is also sent as `background`, so older apps show a solid colour. */
export const STATUS_GRADIENTS: [string, string][] = [
  ['#7C3AED', '#DB2777'], ['#1D4ED8', '#0891B2'], ['#0E7C66', '#65A30D'], ['#C2410C', '#CA8A04'],
  ['#BE185D', '#F97316'], ['#334155', '#0F172A'], ['#5B3FD9', '#0369A1'], ['#B91C1C', '#7C3AED'],
];

export interface StatusLook { background: string; gradient?: [string, string] }
/** Everything the palette offers: the solid colours, then the gradients. */
export const STATUS_LOOKS: StatusLook[] = [
  ...STATUS_BACKGROUNDS.map((background) => ({ background })),
  ...STATUS_GRADIENTS.map((g) => ({ background: g[0], gradient: g })),
];

export const STATUS_ALIGNS = ['center', 'left', 'right'] as const;
export type StatusAlign = (typeof STATUS_ALIGNS)[number];
export interface StatusTextStyle { gradient?: [string, string]; align?: StatusAlign }

const HEX = /^#[0-9a-fA-F]{6}$/;
/** A style from the network, checked: anything unknown is dropped (a newer app's extras never break this one). */
export function cleanStatusStyle(raw: unknown): StatusTextStyle | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as { gradient?: unknown; align?: unknown };
  const out: StatusTextStyle = {};
  if (Array.isArray(r.gradient) && r.gradient.length === 2 && r.gradient.every((c) => typeof c === 'string' && HEX.test(c))) out.gradient = [r.gradient[0], r.gradient[1]];
  if (typeof r.align === 'string' && (STATUS_ALIGNS as readonly string[]).includes(r.align)) out.align = r.align as StatusAlign;
  return out.gradient || out.align ? out : undefined;
}

/** What to send for a text status: only the parts that differ from the plain look. */
export function styleToSend(look: StatusLook, align: StatusAlign): StatusTextStyle | undefined {
  return cleanStatusStyle({ gradient: look.gradient, align: align === 'center' ? undefined : align });
}

export const nextAlign = (a: StatusAlign): StatusAlign => STATUS_ALIGNS[(STATUS_ALIGNS.indexOf(a) + 1) % STATUS_ALIGNS.length];

/** Combining marks (accents, Indic vowel signs, virama), ZWJ / ZWNJ, emoji variation. */
const MARK = /[\u0300-\u036F\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962\u0963\u0981-\u0983\u09BC-\u09D7\u09E2\u09E3\u0A01-\u0A03\u0A3C-\u0A51\u0A70\u0A71\u0A75\u0A81-\u0A83\u0ABC-\u0ACD\u0AE2\u0AE3\u0B01-\u0B03\u0B3C-\u0B57\u0B82\u0BBE-\u0BCD\u0BD7\u0C00-\u0C04\u0C3E-\u0C56\u0C81-\u0C83\u0CBC-\u0CD6\u0D00-\u0D03\u0D3B-\u0D57\u0D62\u0D63\u200C\u200D\uFE0F]/;
const JOINS = /[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D\u200D]/;

/** Font button preview in the person's own words (first letters, whole syllables), so a font that doesn't
 *  change their script shows that; "Aa" before anything is typed. */
export function fontPreview(text: string, letters = 2): string {
  let out = '';
  let bases = 0;
  let joined = false;
  for (const ch of text.trim()) {
    if (/\s/.test(ch)) { if (bases) break; continue; }
    if (!MARK.test(ch) && !joined) {
      if (bases === letters) break;
      bases++;
    }
    joined = JOINS.test(ch);
    out += ch;
  }
  return out || 'Aa';
}
