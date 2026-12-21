/**
 * Chat bubble themes: a matched pair — the colour of messages you send and of messages you receive —
 * with readable text on each, in a dark and a light variant. Pure (unit-tested); the saved choice and
 * hook live in `bubbleTheme.ts`. "Default" follows the app theme's accent.
 */
import { contrast, inkOn, rgba, type Palette, type ThemeMode } from '@/theme/palettes';

export interface BubblePair { sent: string; sentText: string; recv: string; recvText: string }
export interface BubbleTheme { id: string; label: string; dark: Omit<BubblePair, 'sentText' | 'recvText'> & Partial<BubblePair>; light: Omit<BubblePair, 'sentText' | 'recvText'> & Partial<BubblePair> }

export const DEFAULT_BUBBLE = 'default';

export const BUBBLE_THEMES: readonly BubbleTheme[] = [
  { id: 'mint', label: 'Mint', dark: { sent: '#1D5C48', recv: '#23272B' }, light: { sent: '#DCF5E3', recv: '#FFFFFF' } },
  { id: 'ocean', label: 'Ocean', dark: { sent: '#134E6F', recv: '#1E2630' }, light: { sent: '#D6ECFA', recv: '#FFFFFF' } },
  { id: 'lavender', label: 'Lavender', dark: { sent: '#4C3A86', recv: '#2A2733' }, light: { sent: '#E9E1FB', recv: '#FFFFFF' } },
  { id: 'sunset', label: 'Sunset', dark: { sent: '#9A3412', recv: '#2B2320' }, light: { sent: '#FFE3D3', recv: '#FFFFFF' } },
  { id: 'rose', label: 'Rose', dark: { sent: '#9D174D', recv: '#2A2026' }, light: { sent: '#FCE1EC', recv: '#FFFFFF' } },
  { id: 'gold', label: 'Gold', dark: { sent: '#7A5C0E', recv: '#29261F' }, light: { sent: '#FBF0C9', recv: '#FFFFFF' } },
  { id: 'midnight', label: 'Midnight', dark: { sent: '#1E3A8A', recv: '#1C1F2A' }, light: { sent: '#DCE6FF', recv: '#FFFFFF' } },
  { id: 'forest', label: 'Forest', dark: { sent: '#166534', recv: '#1F2721' }, light: { sent: '#DDF3E1', recv: '#F4F1EA' } },
  { id: 'coffee', label: 'Coffee', dark: { sent: '#6F4E37', recv: '#2A2420' }, light: { sent: '#EFE3D6', recv: '#FFFFFF' } },
  { id: 'mono', label: 'Mono', dark: { sent: '#3F3F46', recv: '#232327' }, light: { sent: '#E4E4E7', recv: '#FFFFFF' } },
  { id: 'candy', label: 'Candy', dark: { sent: '#BE185D', recv: '#3B1D47' }, light: { sent: '#F472B6', recv: '#F3E8FF' } },
  { id: 'neon', label: 'Neon', dark: { sent: '#22D3EE', recv: '#1F2937' }, light: { sent: '#67E8F9', recv: '#FFFFFF' } },
  { id: 'peach', label: 'Peach', dark: { sent: '#FDBA74', recv: '#2B2A33' }, light: { sent: '#FED7AA', recv: '#FFFFFF' } },
  { id: 'berry', label: 'Berry', dark: { sent: '#7E22CE', recv: '#3B2F4A' }, light: { sent: '#E9D5FF', recv: '#FDF4FF' } },
  { id: 'lime', label: 'Lime', dark: { sent: '#A3E635', recv: '#1F2A1A' }, light: { sent: '#D9F99D', recv: '#FFFFFF' } },
  { id: 'crimson', label: 'Crimson', dark: { sent: '#B91C1C', recv: '#2A1F1F' }, light: { sent: '#FECACA', recv: '#FFFFFF' } },
];

export interface ResolvedBubbles extends BubblePair {
  /** time / ticks / secondary text on each bubble */
  sentMeta: string;
  recvMeta: string;
  /** names, links, quoted-message bars on each bubble */
  sentAccent: string;
  recvAccent: string;
}

const textOn = (bg: string) => (inkOn(bg) === '#FFFFFF' ? '#F5F5F7' : '#16161A');

function finish(p: BubblePair, palette: Palette): ResolvedBubbles {
  // the app accent where it reads well on the bubble, else the bubble's own text colour
  const accentOn = (bg: string, text: string) => (contrast(palette.accentText, bg) >= 3 ? palette.accentText : text);
  return {
    ...p,
    sentMeta: rgba(p.sentText, 0.62),
    recvMeta: rgba(p.recvText, 0.6),
    sentAccent: accentOn(p.sent, p.sentText),
    recvAccent: accentOn(p.recv, p.recvText),
  };
}

/** The pair to draw: a theme by id (unknown → default), for the current mode and palette. */
export function resolveBubbles(id: string, mode: ThemeMode, palette: Palette): ResolvedBubbles {
  const t = BUBBLE_THEMES.find((x) => x.id === id);
  if (!t) return finish({ sent: palette.bubbleSent, recv: palette.bubbleRecv, sentText: textOn(palette.bubbleSent), recvText: textOn(palette.bubbleRecv) }, palette);
  const v = t[mode];
  return finish({ sent: v.sent, recv: v.recv, sentText: v.sentText ?? textOn(v.sent), recvText: v.recvText ?? textOn(v.recv) }, palette);
}

export const bubbleLabel = (id: string) => BUBBLE_THEMES.find((t) => t.id === id)?.label ?? 'Default';
export const isBubbleTheme = (id: unknown): id is string => typeof id === 'string' && (id === DEFAULT_BUBBLE || BUBBLE_THEMES.some((t) => t.id === id));
