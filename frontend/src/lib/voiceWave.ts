/** Voice-note bubble helpers (pure). */

/** A steady-looking waveform for a voice note: the same bars every time for the same message. */
export function waveFor(seed: string, bars = 34): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const out: number[] = [];
  let prev = 0.4;
  for (let i = 0; i < bars; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    const r = ((h >>> 0) % 1000) / 1000;
    // smooth a little so it reads like speech, quieter at both ends
    const edge = Math.min(1, (i + 1) / 4, (bars - i) / 4);
    prev = Math.max(0.12, Math.min(1, (prev * 0.45 + r * 0.55) * (0.55 + 0.45 * edge)));
    out.push(+prev.toFixed(3));
  }
  return out;
}

/** 0:07, 1:05, 12:30 */
export function voiceTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Where a finger at `x` (of a `width`-wide waveform) seeks to, 0..1. */
export const seekFraction = (x: number, width: number) => (width > 0 ? Math.max(0, Math.min(1, x / width)) : 0);

/** Squeeze the recorded levels into `n` bars (loudest in each slice). */
export function toBars(levels: number[], n = 40): number[] {
  if (!levels.length) return Array.from({ length: n }, () => 0.15);
  return Array.from({ length: n }, (_, i) => {
    const a = Math.floor((i * levels.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * levels.length) / n));
    return Math.max(...levels.slice(a, b));
  });
}
