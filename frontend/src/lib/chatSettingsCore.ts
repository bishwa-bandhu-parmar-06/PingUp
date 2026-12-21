/**
 * Settings › Chats — the pure rules (unit-tested). The saved copy and the hook live in `chatSettings.ts`.
 *  - Enter is send · Media visibility · Font size · Default reactions · Sticker suggestions ·
 *    Recent media suggestions (Keep chats archived is an account setting, kept in the store)
 */
import { EMOJI_GROUPS, QUICK_REACTIONS } from './emoji';

export type FontSize = 'small' | 'medium' | 'large';
export interface ChatSettings {
  enterIsSend: boolean;
  /** save photos and videos I receive to the phone's gallery (a chat can override it in Contact / Group info) */
  mediaVisibility: boolean;
  fontSize: FontSize;
  /** the reactions shown when you long-press a message (always 6, all different) */
  reactions: string[];
  stickerSuggestions: boolean;
  recentMediaSuggestions: boolean;
}

export const REACTION_SLOTS = 6;
export const DEFAULT_CHAT_SETTINGS: ChatSettings = {
  enterIsSend: false,
  mediaVisibility: true,
  fontSize: 'medium',
  reactions: [...QUICK_REACTIONS],
  stickerSuggestions: true,
  recentMediaSuggestions: true,
};

export const FONT_SIZES: { key: FontSize; label: string }[] = [
  { key: 'small', label: 'Small' },
  { key: 'medium', label: 'Medium' },
  { key: 'large', label: 'Large' },
];
/** message text size in chats */
export const FONT_SCALE: Record<FontSize, number> = { small: 0.87, medium: 1, large: 1.2 };
export const fontLabel = (f: FontSize) => FONT_SIZES.find((x) => x.key === f)?.label ?? 'Medium';

const EMOJI_ONE = /^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\uFE0F\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*\uFE0F?$/u;
const EMOJI_ALL = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*\uFE0F?|\p{Regional_Indicator}{2}/gu;
/** One emoji (with skin tone / ZWJ joins / variation selector) — a valid reaction. */
export const isSingleEmoji = (s: string) => s.length <= 16 && (EMOJI_ONE.test(s) || /^\p{Regional_Indicator}{2}$/u.test(s));

/** Emoji-only text of 1–3 emoji: shown big in the chat (like a sticker). */
export function jumboEmojiCount(text: string | undefined): number {
  const t = (text ?? '').replace(/\s+/g, '');
  if (!t || t.length > 40) return 0;
  const parts = t.match(EMOJI_ALL) ?? [];
  return parts.join('') === t && parts.length <= 3 ? parts.length : 0;
}

/** Read the saved JSON defensively: anything missing or odd falls back to the default. */
export function parseChatSettings(raw: string | null | undefined): ChatSettings {
  if (!raw) return DEFAULT_CHAT_SETTINGS;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return DEFAULT_CHAT_SETTINGS;
  }
  if (!o || typeof o !== 'object') return DEFAULT_CHAT_SETTINGS;
  const bool = (k: keyof ChatSettings) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : (DEFAULT_CHAT_SETTINGS[k] as boolean));
  const fontSize = FONT_SIZES.some((f) => f.key === o.fontSize) ? (o.fontSize as FontSize) : DEFAULT_CHAT_SETTINGS.fontSize;
  return {
    enterIsSend: bool('enterIsSend'),
    mediaVisibility: bool('mediaVisibility'),
    stickerSuggestions: bool('stickerSuggestions'),
    recentMediaSuggestions: bool('recentMediaSuggestions'),
    fontSize,
    reactions: cleanReactions(o.reactions),
  };
}

/** Exactly 6 different single emoji; gaps are filled from the defaults. */
export function cleanReactions(v: unknown): string[] {
  const picked = Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string' && isSingleEmoji(e)) : [];
  const out = [...new Set(picked)].slice(0, REACTION_SLOTS);
  for (const d of QUICK_REACTIONS) if (out.length < REACTION_SLOTS && !out.includes(d)) out.push(d);
  return out;
}

/** Put `emoji` in slot `index`; if it was already in another slot, the two swap (no duplicates). */
export function setReaction(list: string[], index: number, emoji: string): string[] {
  if (index < 0 || index >= list.length || !isSingleEmoji(emoji)) return list;
  const next = list.slice();
  const at = next.indexOf(emoji);
  if (at === index) return list;
  if (at >= 0) next[at] = next[index];
  next[index] = emoji;
  return next;
}

/**
 * Sticker suggestions: typing a single emoji offers big "stickers" of it and its neighbours from the
 * same emoji group (tap one to send it straight away). Up to 8, the typed emoji first.
 */
export function stickerSuggestionsFor(text: string): string[] {
  const t = text.trim();
  if (!isSingleEmoji(t)) return [];
  const base = t.replace(/\uFE0F/g, '');
  const group = EMOJI_GROUPS.find((g) => g.list.some((e) => e.replace(/\uFE0F/g, '') === base));
  const near = group ? group.list.filter((e) => e.replace(/\uFE0F/g, '') !== base) : [];
  const i = group ? group.list.findIndex((e) => e.replace(/\uFE0F/g, '') === base) : -1;
  // the neighbours around it in its group first (similar faces / hearts / food…)
  const around = i >= 0 ? [...near.slice(Math.max(0, i - 3), i + 4), ...near] : near;
  return [t, ...new Set(around)].slice(0, 8);
}

/** Recent media suggestions: photos / videos taken in the last few minutes that weren't dismissed. */
export const RECENT_MEDIA_WINDOW_MS = 10 * 60_000;
export function recentMediaToSuggest<T extends { id: string; creationTime: number }>(assets: T[], now: number, dismissed: ReadonlySet<string>, max = 4): T[] {
  return assets
    .filter((a) => now - a.creationTime <= RECENT_MEDIA_WINDOW_MS && a.creationTime <= now + 60_000 && !dismissed.has(a.id))
    .sort((a, b) => b.creationTime - a.creationTime)
    .slice(0, max);
}

/** Should a received photo / video go to the gallery? A chat's own choice wins over the setting; view-once never. */
export function shouldSaveToGallery(opts: { global: boolean; chatChoice?: 'default' | 'on' | 'off'; kind: string; viewOnce?: boolean }): boolean {
  if (opts.viewOnce || (opts.kind !== 'image' && opts.kind !== 'video')) return false;
  if (opts.chatChoice === 'on') return true;
  if (opts.chatChoice === 'off') return false;
  return opts.global;
}

/* ---------------- Chat history › Export chat ---------------- */
export interface ExportLine { createdAt: number; sender: string; kind: string; text?: string; caption?: string; fileName?: string; deleted?: boolean; poll?: string; system?: boolean }

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const OMITTED: Record<string, string> = { image: '<Photo omitted>', video: '<Video omitted>', voice: '<Voice message omitted>', document: '<Document omitted>', viewOnce: '<View once media omitted>', call: '<Call>' };

/** A chat as plain text, oldest first: "21/12/2026, 10:30 - Rahul: hello" (media is left out). */
export function formatChatExport(title: string, lines: ExportLine[], exportedAt: number): string {
  const head = [`PingUp chat with ${title}`, `Exported ${stamp(exportedAt)} · media not included`, ''];
  const body = [...lines].sort((a, b) => a.createdAt - b.createdAt).map((l) => {
    if (l.system) return `${stamp(l.createdAt)} - ${l.text ?? ''}`.trimEnd();
    const what = l.deleted
      ? 'This message was deleted'
      : l.kind === 'text' ? l.text ?? ''
        : l.kind === 'poll' ? `POLL: ${l.poll ?? ''}`
          : l.kind === 'document' ? `${l.fileName ?? 'Document'} <Document omitted>${l.caption ? ` ${l.caption}` : ''}`
            : `${OMITTED[l.kind] ?? '<Media omitted>'}${l.caption ? ` ${l.caption}` : ''}`;
    return `${stamp(l.createdAt)} - ${l.sender}: ${what}`;
  });
  return [...head, ...body, ''].join('\n');
}
/** A safe file name for the export: "PingUp chat with Rahul.txt" */
export const exportFileName = (title: string) => `PingUp chat with ${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 60) || 'chat'}.txt`;
