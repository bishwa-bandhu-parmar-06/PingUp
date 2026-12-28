/** WhatsApp-style message formatting (pure, unit-tested): *bold*, _italic_, ~strike~, ```monospace```, `code`,
 *  ||spoiler||. Markers only count at word boundaries, never inside links / e-mails, and never across lines. */

export interface FmtRun {
  text: string;
  bold?: true;
  italic?: true;
  strike?: true;
  /** `inline code` */
  code?: true;
  /** ```monospace block``` */
  mono?: true;
  /** spoilers are numbered so each one is revealed on its own */
  spoiler?: number;
}
type Style = Omit<FmtRun, 'text'>;

const LINKISH = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+\.[^\s<>"]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const MARKERS = ['||', '*', '_', '~'] as const;
type Marker = (typeof MARKERS)[number];
const FLAG: Record<Marker, keyof Style> = { '*': 'bold', _: 'italic', '~': 'strike', '||': 'spoiler' };
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const isSpace = (c: string | undefined) => !c || /\s/.test(c);

/** Links and e-mails: no marker inside them counts. A marker hugging a link ("*https://x.com*") is not part of it. */
function protectedMask(s: string): Uint8Array {
  const mask = new Uint8Array(s.length);
  for (const m of s.matchAll(LINKISH)) {
    const start = m.index ?? 0;
    let tok = m[0];
    const before = s[start - 1];
    if (before && '*_~|'.includes(before)) tok = tok.replace(/[*_~|]+$/, '');
    mask.fill(1, start, start + tok.length);
  }
  return mask;
}

/** Per text part: guarded chars, line ends and every valid closer per marker, so each lookup is a binary search. */
interface Scan {
  s: string;
  guard: Uint8Array;
  lineEnd: Int32Array;
  closers: Record<Marker, number[]>;
}

function scan(s: string): Scan {
  const guard = protectedMask(s);
  const lineEnd = new Int32Array(s.length + 1);
  let next = s.length;
  for (let k = s.length; k >= 0; k--) {
    if (s[k] === '\n') next = k;
    lineEnd[k] = next;
  }
  const closers = { '||': [], '*': [], _: [], '~': [] } as Record<Marker, number[]>;
  for (let j = 1; j < s.length; j++) {
    if (guard[j]) continue;
    for (const mk of MARKERS) {
      if (!s.startsWith(mk, j)) continue;
      if (isSpace(s[j - 1]) || isWordChar(s[j + mk.length])) break;
      if (mk !== '||' && s[j + 1] === mk[0]) break;
      closers[mk].push(j);
      break;
    }
  }
  return { s, guard, lineEnd, closers };
}

/** Formats s[from, limit). Each nesting level visits a char once, so work stays near-linear. */
function parseInline(sc: Scan, from: number, limit: number, base: Style, out: FmtRun[], spoilers: { n: number }) {
  const { s, guard } = sc;
  let plainFrom = from;
  const flush = (to: number) => {
    if (to > plainFrom) out.push({ ...base, text: s.slice(plainFrom, to) });
  };
  let i = from;
  while (i < limit) {
    const marker = guard[i] ? undefined : MARKERS.find((mk) => i + mk.length <= limit && s.startsWith(mk, i));
    const flag = marker && FLAG[marker];
    if (marker && flag && !base[flag]) {
      const end = closerOf(sc, i, from, limit, marker);
      if (end > 0) {
        flush(i);
        const style: Style = { ...base, [flag]: flag === 'spoiler' ? ++spoilers.n : true };
        parseInline(sc, i + marker.length, end, style, out, spoilers);
        i = end + marker.length;
        plainFrom = i;
        continue;
      }
    }
    i++;
  }
  flush(limit);
}

/** Where the marker opened at `i` closes (inside [from, limit)), or -1. */
function closerOf(sc: Scan, i: number, from: number, limit: number, marker: Marker): number {
  const { s } = sc;
  const open = i + marker.length;
  const prev = i > from ? s[i - 1] : undefined;
  if (isWordChar(prev) || isSpace(open < limit ? s[open] : undefined) || (open + marker.length <= limit && s.startsWith(marker, open))) return -1;
  if (marker !== '||' && prev === marker[0]) return -1;
  const list = sc.closers[marker];
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < open + 1) lo = mid + 1;
    else hi = mid;
  }
  const j = list[lo];
  if (j === undefined || j >= sc.lineEnd[open] || j + marker.length > limit) return -1;
  return j;
}

/** Longer text is formatted up to here and shown plain after, so a crafted message can't stall the UI. */
export const FORMAT_LIMIT = 8000;

/** Message text → styled runs. Text without markers comes back as one plain run. */
export function parseFormatted(text: string, limit = FORMAT_LIMIT): FmtRun[] {
  const head = text.length > limit ? text.slice(0, limit) : text;
  const tail = text.slice(head.length);
  const out: FmtRun[] = [];
  const spoilers = { n: 0 };
  // code first: nothing inside ``` or ` is formatted
  const CODE = /```([\s\S]+?)```|`([^`\n]+)`/g;
  let at = 0;
  const inline = (part: string) => {
    if (part) parseInline(scan(part), 0, part.length, {}, out, spoilers);
  };
  for (const m of head.matchAll(CODE)) {
    const start = m.index ?? 0;
    inline(head.slice(at, start));
    if (m[1] !== undefined) out.push({ text: m[1], mono: true });
    else out.push({ text: m[2], code: true });
    at = start + m[0].length;
  }
  inline(head.slice(at));
  if (tail) out.push({ text: tail });
  return out.length ? merge(out) : [{ text }];
}

function merge(runs: FmtRun[]): FmtRun[] {
  const out: FmtRun[] = [];
  const same = (a: FmtRun, b: FmtRun) => a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.code === b.code && a.mono === b.mono && a.spoiler === b.spoiler;
  for (const r of runs) {
    const prev = out.at(-1);
    if (prev && same(prev, r)) prev.text += r.text;
    else if (r.text) out.push({ ...r });
  }
  return out;
}

export const hasFormatting = (text: string) => parseFormatted(text).some((r) => r.bold || r.italic || r.strike || r.code || r.mono || r.spoiler);

/** Chat list / notification preview: markers stripped, spoilers hidden. */
const previewCache = new Map<string, string>();
export function plainPreview(text: string): string {
  if (!/[*_~|`]/.test(text)) return text;
  const hit = previewCache.get(text);
  if (hit !== undefined) return hit;
  const out = parseFormatted(text).map((r) => (r.spoiler ? '▒▒▒' : r.text)).join('');
  // small memo: the chat list re-renders the same previews often
  if (previewCache.size >= 300) previewCache.delete(previewCache.keys().next().value as string);
  previewCache.set(text, out);
  return out;
}

const WRAP = { bold: '*', italic: '_', strike: '~', mono: '```', spoiler: '||' } as const;
export type WrapKind = keyof typeof WRAP;

/** Composer: put markers around the selection (or take them off when it's already wrapped). */
export function wrapSelection(text: string, sel: { start: number; end: number }, kind: WrapKind): { text: string; selection: { start: number; end: number } } {
  const mk = WRAP[kind];
  let { start, end } = sel;
  if (start > end) [start, end] = [end, start];
  // leave surrounding spaces outside the markers ("*word* " not "*word *")
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  if (start === end) return { text, selection: sel };
  const before = text.slice(0, start);
  const inner = text.slice(start, end);
  const after = text.slice(end);
  if (before.endsWith(mk) && after.startsWith(mk)) {
    return { text: before.slice(0, -mk.length) + inner + after.slice(mk.length), selection: { start: start - mk.length, end: end - mk.length } };
  }
  if (inner.length > 2 * mk.length && inner.startsWith(mk) && inner.endsWith(mk)) {
    return { text: before + inner.slice(mk.length, -mk.length) + after, selection: { start, end: end - 2 * mk.length } };
  }
  return { text: before + mk + inner + mk + after, selection: { start: start + mk.length, end: end + mk.length } };
}

/** "@everyone" written as a mention (not inside a word, an e-mail or code). */
export function mentionsEveryone(text: string | undefined): boolean {
  if (!text) return false;
  const outsideCode = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, ' ');
  return /(^|[^\p{L}\p{N}_.@])@everyone(?![\p{L}\p{N}_])/iu.test(outsideCode);
}

/** "@username" written as a mention of this user (not inside a word, an e-mail or code). */
export function mentionsUser(text: string | undefined, username: string | undefined): boolean {
  if (!text || !username) return false;
  const outsideCode = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, ' ');
  const u = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}_.@])@${u}(?![\\p{L}\\p{N}_]|\\.[\\p{L}\\p{N}])`, 'iu').test(outsideCode);
}

/** username → the name this phone shows (set by data/people); previews read @name, like the bubble */
let mentionNamer: ((username: string) => string | undefined) | null = null;
export const setMentionNamer = (f: typeof mentionNamer) => { mentionNamer = f; };
export function nameMentions(text: string): string {
  const f = mentionNamer;
  if (!f || !text.includes('@')) return text;
  return text.replace(/(^|[^\p{L}\p{N}_.@])@([A-Za-z0-9](?:[A-Za-z0-9._]{0,22}[A-Za-z0-9])?)(?![\p{L}\p{N}_])/gu, (all, pre: string, u: string) => {
    const name = f(u);
    return name ? `${pre}@${name}` : all;
  });
}
