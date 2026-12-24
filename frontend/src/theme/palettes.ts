/** App theme palettes: a dark and a light base, recoloured by the chosen accent. Pure (no React Native), so it is
 *  unit-tested. `colors` (theme/colors.ts) is filled from `resolvePalette()`. */
import { t } from '../i18n/core';

export type ThemeMode = 'dark' | 'light';
export type ThemePref = 'dark' | 'light' | 'system';

export interface Palette {
  bg: string; surface: string; raised: string; border: string; borderStrong: string;
  accent: string; accentHover: string; accentText: string; accentTint: string;
  bubbleSent: string; bubbleRecv: string;
  text: string; textSecondary: string; textTertiary: string;
  online: string; success: string; selection: string; danger: string; endCall: string;
  tickPending: string; tickSent: string; tickDelivered: string;
  white: string; black: string; scrim: string;
  /** pressed-row / pressed-button highlight (a faint wash of the text colour: white in Dark, black in Light) */
  pressed: string;
  /** a stronger pressed wash for filled tiles and chips */
  pressedStrong: string;
  /** Android ripple colour (`android_ripple.color`) */
  ripple: string;
  /** the faint square behind a settings-row icon */
  iconTile: string;
  /** an unchecked checkbox / radio ring: ≥3:1 on surface and raised */
  control: string;
  /** unread badge of a muted chat (grey pill + its text) */
  badgeMuted: string; badgeMutedText: string;
  /** "inverted" unread badge (e.g. on the active Chats tab pill) */
  badgeInverted: string; badgeInvertedText: string;
  /** read ticks (Settings › Chats › Read receipts colour), each readable on this theme's sent bubble */
  tickReadCyan: string; tickReadRose: string;
}

/* ---------------- colour maths ---------------- */
const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbToHex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
/** a → b by t (0 = a, 1 = b) */
export function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}
export const rgba = (hex: string, alpha: number) => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
};
/** WCAG relative luminance */
export function luminance(hex: string): number {
  const c = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** Lighten (towards white) or darken until it reaches `min` contrast on `bg`. */
export function readableOn(color: string, bg: string, min = 4.5): string {
  const toward = luminance(bg) < 0.4 ? '#FFFFFF' : '#000000';
  let c = color;
  for (let t = 0; t <= 1.0001 && contrast(c, bg) < min; t += 0.05) c = mix(color, toward, t);
  return c;
}
/** Black or white text, whichever reads better on `bg`. */
export const inkOn = (bg: string) => (contrast('#FFFFFF', bg) >= contrast('#111114', bg) ? '#FFFFFF' : '#111114');

/* ---------------- accents ---------------- */
export interface Accent { id: string; label: string; hex: string }
export const ACCENTS: readonly Accent[] = [
  { id: 'maroon', get label() { return t('names.accentPingUpMaroon'); }, hex: '#8B1E3F' },
  { id: 'rose', get label() { return t('names.accentRose'); }, hex: '#D6336C' },
  { id: 'coral', get label() { return t('names.accentCoral'); }, hex: '#E8590C' },
  { id: 'amber', get label() { return t('names.accentAmber'); }, hex: '#D97706' },
  { id: 'emerald', get label() { return t('names.accentEmerald'); }, hex: '#059669' },
  { id: 'teal', get label() { return t('names.accentTeal'); }, hex: '#0D9488' },
  { id: 'ocean', get label() { return t('names.accentOcean'); }, hex: '#0284C7' },
  { id: 'indigo', get label() { return t('names.accentIndigo'); }, hex: '#4F46E5' },
  { id: 'violet', get label() { return t('names.accentViolet'); }, hex: '#7C3AED' },
  { id: 'grape', get label() { return t('names.accentGrape'); }, hex: '#9333EA' },
  { id: 'slate', get label() { return t('names.accentSlate'); }, hex: '#475569' },
  { id: 'graphite', get label() { return t('names.accentGraphite'); }, hex: '#3F3F46' },
];
export const DEFAULT_ACCENT = 'maroon';
export const accentById = (id: string) => ACCENTS.find((a) => a.id === id) ?? ACCENTS[0];

/* ---------------- bases ---------------- */
const DARK_BASE = {
  bg: '#0F0F12', surface: '#18181D', raised: '#1F1F25', border: '#26262E', borderStrong: '#3A3A44',
  bubbleRecv: '#24242B',
  text: '#F2F2F5', textSecondary: '#9A9AA5', textTertiary: '#84848F',
  tickPending: '#9A9AA5', tickSent: '#A3A3AD', tickDelivered: '#E2E2E8',
  danger: '#F5536E', scrim: 'rgba(0,0,0,0.65)',
  pressed: 'rgba(255,255,255,0.06)', pressedStrong: 'rgba(255,255,255,0.12)', ripple: 'rgba(255,255,255,0.12)',
  iconTile: 'rgba(255,255,255,0.06)', control: '#6E6E7A',
  badgeMuted: '#3A3A44', badgeMutedText: '#D4D4DA',
};
const LIGHT_BASE = {
  bg: '#F7F5F6', surface: '#FFFFFF', raised: '#FFFFFF', border: '#E6E1E3', borderStrong: '#CFC8CB',
  bubbleRecv: '#FFFFFF',
  text: '#16161A', textSecondary: '#5E5E69', textTertiary: '#6B6B76',
  tickPending: '#7A7A85', tickSent: '#6B6B76', tickDelivered: '#5E5E69',
  danger: '#C8102E', scrim: 'rgba(0,0,0,0.45)',
  pressed: 'rgba(0,0,0,0.06)', pressedStrong: 'rgba(0,0,0,0.1)', ripple: 'rgba(0,0,0,0.1)',
  iconTile: 'rgba(0,0,0,0.05)', control: '#85858F',
  // a dark grey pill with white digits (the old #CFC8CB pill with #D4D4DA digits was ~1.1:1)
  badgeMuted: '#6B6B76', badgeMutedText: '#FFFFFF',
};
const SHARED = {
  online: '#22C55E', success: '#34D399', selection: 'rgba(0,168,132,0.22)', endCall: '#E5484D',
  white: '#FFFFFF', black: '#000000',
};

export function resolvePalette(mode: ThemeMode, accentId: string): Palette {
  const a = accentById(accentId).hex;
  if (mode === 'dark') {
    // PingUp's original maroon tokens are kept exactly for the default accent
    const maroon = accentId === 'maroon';
    const bubbleSent = maroon ? '#5C162B' : mix(a, '#000000', 0.42);
    return {
      ...DARK_BASE, ...SHARED,
      accent: a,
      accentHover: maroon ? '#A6264C' : mix(a, '#FFFFFF', 0.12),
      accentText: maroon ? '#E0577F' : readableOn(mix(a, '#FFFFFF', 0.25), DARK_BASE.bg, 5),
      accentTint: rgba(a, 0.28),
      bubbleSent,
      // the inverted badge is a light pill: accent digits on it (darkened if the accent is too light)
      badgeInverted: DARK_BASE.text, badgeInvertedText: readableOn(a, DARK_BASE.text, 4.5),
      tickReadCyan: readableOn('#38BDF8', bubbleSent, 3), tickReadRose: readableOn('#FB7185', bubbleSent, 3),
    };
  }
  // a pale tint of the accent (dark text on it), like a light-mode messenger
  const bubbleSent = mix(a, '#FFFFFF', 0.84);
  return {
    ...LIGHT_BASE, ...SHARED,
    accent: a,
    accentHover: mix(a, '#000000', 0.12),
    accentText: readableOn(a, LIGHT_BASE.bg, 4.8),
    accentTint: rgba(a, 0.14),
    bubbleSent,
    tickSent: '#6B6B76',
    // Light: a near-black pill with a light tint of the accent (accent on #16161A was ~2:1 for maroon)
    badgeInverted: LIGHT_BASE.text, badgeInvertedText: readableOn(mix(a, '#FFFFFF', 0.55), LIGHT_BASE.text, 4.5),
    // the Dark sky/rose were ~1.7:1 / 2.1:1 on the pale sent bubble: deeper shades of the same hues
    tickReadCyan: readableOn('#0284C7', bubbleSent, 3), tickReadRose: readableOn('#E11D48', bubbleSent, 3),
  };
}

/** "System" follows the phone (unknown → dark, PingUp's home look). */
export const resolveMode = (pref: ThemePref, system: string | null | undefined): ThemeMode =>
  pref === 'system' ? (system === 'light' ? 'light' : 'dark') : pref;

export interface AppThemeSetting { mode: ThemePref; accent: string }
export const DEFAULT_APP_THEME: AppThemeSetting = { mode: 'dark', accent: DEFAULT_ACCENT };

export function parseAppTheme(raw: string | null | undefined): AppThemeSetting {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<AppThemeSetting>) : null;
    const mode = v && (v.mode === 'dark' || v.mode === 'light' || v.mode === 'system') ? v.mode : DEFAULT_APP_THEME.mode;
    const accent = v && typeof v.accent === 'string' && ACCENTS.some((x) => x.id === v.accent) ? v.accent : DEFAULT_ACCENT;
    return { mode, accent };
  } catch {
    return DEFAULT_APP_THEME;
  }
}
export const themeLabel = (pref: ThemePref) => (pref === 'dark' ? 'Dark' : pref === 'light' ? 'Light' : 'System default');
