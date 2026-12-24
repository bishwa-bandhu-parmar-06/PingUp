/** Chat wallpapers: the default doodle, built-in presets and a custom photo, each with a dimming level. Pure data
 *  and helpers (no React Native imports), so they can be unit-tested. */
import { t } from '../i18n/core';

export type WallpaperScheme = 'dark' | 'light';
export type WallpaperPattern = 'doodle' | 'grid' | 'dots' | null;

export interface WallpaperLook {
  /** top → bottom gradient (same colour twice = solid) */
  colors: readonly [string, string];
  pattern: WallpaperPattern;
  /** stroke / dot colour of the pattern */
  ink: string;
  /** pattern opacity: kept low so bubbles, timestamps and text stay crisp */
  inkOpacity: number;
}

export interface WallpaperPreset {
  id: string;
  label: string;
  dark: WallpaperLook;
  light: WallpaperLook;
}

const DARK_INK = '#F2F2F5';
const LIGHT_INK = '#5C162B';

/** The default: subtle doodles (≈5.5% in dark, ≈7.5% in light). */
export const DOODLE: WallpaperPreset = {
  id: 'doodle',
  get label() { return t('names.wpDefaultDoodle'); },
  dark: { colors: ['#121216', '#0F0F12'], pattern: 'doodle', ink: DARK_INK, inkOpacity: 0.055 },
  light: { colors: ['#F1EAE6', '#ECE3DF'], pattern: 'doodle', ink: LIGHT_INK, inkOpacity: 0.075 },
};

/** Built-in presets, tuned to PingUp's maroon / charcoal palette in both modes. */
export const PRESETS: readonly WallpaperPreset[] = [
  {
    id: 'midnight-grid',
    get label() { return t('names.wpMidnightGrid'); },
    dark: { colors: ['#14141C', '#0C0C10'], pattern: 'grid', ink: DARK_INK, inkOpacity: 0.045 },
    light: { colors: ['#F4F2F5', '#EAE7EC'], pattern: 'grid', ink: '#26262E', inkOpacity: 0.06 },
  },
  {
    id: 'soft-gradient',
    get label() { return t('names.wpSoftGradient'); },
    dark: { colors: ['#2A0D18', '#0F0F12'], pattern: null, ink: DARK_INK, inkOpacity: 0 },
    light: { colors: ['#F8E6EC', '#F3EFF1'], pattern: null, ink: LIGHT_INK, inkOpacity: 0 },
  },
  {
    id: 'ocean-dusk',
    get label() { return t('names.wpOceanDusk'); },
    dark: { colors: ['#0C1A2B', '#0F0F12'], pattern: null, ink: DARK_INK, inkOpacity: 0 },
    light: { colors: ['#E2EDF6', '#F1F4F8'], pattern: null, ink: '#0C1A2B', inkOpacity: 0 },
  },
  {
    id: 'minimal-dots',
    get label() { return t('names.wpMinimalDots'); },
    dark: { colors: ['#141419', '#141419'], pattern: 'dots', ink: DARK_INK, inkOpacity: 0.07 },
    light: { colors: ['#F4F2F2', '#F4F2F2'], pattern: 'dots', ink: '#26262E', inkOpacity: 0.09 },
  },
  {
    id: 'warm-sand',
    get label() { return t('names.wpWarmSand'); },
    dark: { colors: ['#271D15', '#121010'], pattern: null, ink: DARK_INK, inkOpacity: 0 },
    light: { colors: ['#F5ECDD', '#EEE2CF'], pattern: null, ink: '#5A4632', inkOpacity: 0 },
  },
  {
    id: 'forest-mist',
    get label() { return t('names.wpForestMist'); },
    dark: { colors: ['#0E2219', '#0F0F12'], pattern: null, ink: DARK_INK, inkOpacity: 0 },
    light: { colors: ['#E3EFE7', '#EEF3EF'], pattern: null, ink: '#0E2219', inkOpacity: 0 },
  },
  {
    id: 'deep-plum',
    get label() { return t('names.wpDeepPlum'); },
    dark: { colors: ['#1E1433', '#0F0F12'], pattern: null, ink: DARK_INK, inkOpacity: 0 },
    light: { colors: ['#EDE6F6', '#F3F0F7'], pattern: null, ink: '#1E1433', inkOpacity: 0 },
  },
  {
    id: 'classic-solid',
    get label() { return t('names.wpClassicSolid'); },
    dark: { colors: ['#0B0B0E', '#0B0B0E'], pattern: null, ink: DARK_INK, inkOpacity: 0 },
    light: { colors: ['#ECE5DD', '#ECE5DD'], pattern: null, ink: LIGHT_INK, inkOpacity: 0 },
  },
];

/* ---------------- the wallpaper library (Settings › Appearance › Default chat theme › Wallpaper) ---------------- */

/** Solid colours (the same in light and dark; dimming still applies in dark). */
export const SOLIDS: readonly { color: string; label: string }[] = [
  { color: '#0B0B0E', get label() { return t('names.solidInk'); } }, { color: '#1A1A22', get label() { return t('names.solidCharcoal'); } }, { color: '#2A0D18', get label() { return t('names.solidWine'); } }, { color: '#3B0A1E', get label() { return t('names.solidMaroon'); } },
  { color: '#0C1A2B', get label() { return t('names.solidNavy'); } }, { color: '#0E2A3B', get label() { return t('names.solidDeepSea'); } }, { color: '#0E2219', get label() { return t('names.solidPine'); } }, { color: '#1E3A2B', get label() { return t('names.solidMoss'); } },
  { color: '#1E1433', get label() { return t('names.solidPlum'); } }, { color: '#2E1A47', get label() { return t('names.solidGrape'); } }, { color: '#3A2A1A', get label() { return t('names.solidCocoa'); } }, { color: '#4A2C14', get label() { return t('names.solidRust'); } },
  { color: '#ECE5DD', get label() { return t('names.solidLinen'); } }, { color: '#F5ECDD', get label() { return t('names.solidSand'); } }, { color: '#F8E6EC', get label() { return t('names.solidBlush'); } }, { color: '#E2EDF6', get label() { return t('names.solidSky'); } },
  { color: '#E3EFE7', get label() { return t('names.solidSage'); } }, { color: '#EDE6F6', get label() { return t('names.solidLilac'); } }, { color: '#FFF4D6', get label() { return t('names.solidButter'); } }, { color: '#DDE3EA', get label() { return t('names.solidFog'); } },
  { color: '#B12A55', get label() { return t('names.solidRose'); } }, { color: '#0EA5E9', get label() { return t('names.solidAzure'); } }, { color: '#10B981', get label() { return t('names.solidJade'); } }, { color: '#F59E0B', get label() { return t('names.solidMarigold'); } },
];

/** Gradients: 2–3 stops at an angle (degrees, 0 = top → bottom, 90 = left → right). */
export interface GradientDef { id: string; label: string; colors: readonly string[]; angle: number }
export const GRADIENTS: readonly GradientDef[] = [
  { id: 'aurora', get label() { return t('names.gradAurora'); }, colors: ['#0F2027', '#203A43', '#2C5364'], angle: 160 },
  { id: 'sunrise', get label() { return t('names.gradSunrise'); }, colors: ['#FF9A8B', '#FF6A88', '#FF99AC'], angle: 135 },
  { id: 'peach', get label() { return t('names.gradPeach'); }, colors: ['#FFECD2', '#FCB69F'], angle: 180 },
  { id: 'lagoon', get label() { return t('names.gradLagoon'); }, colors: ['#43CEA2', '#185A9D'], angle: 150 },
  { id: 'twilight', get label() { return t('names.gradTwilight'); }, colors: ['#2B1055', '#7597DE'], angle: 170 },
  { id: 'berry', get label() { return t('names.gradBerry'); }, colors: ['#8E2DE2', '#4A00E0'], angle: 140 },
  { id: 'ember', get label() { return t('names.gradEmber'); }, colors: ['#5C162B', '#B12A55', '#F7797D'], angle: 160 },
  { id: 'mint', get label() { return t('names.gradMint'); }, colors: ['#D4FC79', '#96E6A1'], angle: 160 },
  { id: 'ocean', get label() { return t('names.gradOcean'); }, colors: ['#2E3192', '#1BFFFF'], angle: 160 },
  { id: 'dusk', get label() { return t('names.gradDusk'); }, colors: ['#0F0C29', '#302B63', '#24243E'], angle: 180 },
  { id: 'citrus', get label() { return t('names.gradCitrus'); }, colors: ['#F7971E', '#FFD200'], angle: 150 },
  { id: 'cotton', get label() { return t('names.gradCottonCandy'); }, colors: ['#A1C4FD', '#C2E9FB', '#FBC2EB'], angle: 170 },
  { id: 'forest', get label() { return t('names.gradForest'); }, colors: ['#134E5E', '#71B280'], angle: 160 },
  { id: 'noir', get label() { return t('names.gradNoir'); }, colors: ['#000000', '#434343'], angle: 180 },
  { id: 'flamingo', get label() { return t('names.gradFlamingo'); }, colors: ['#F857A6', '#FF5858'], angle: 140 },
  { id: 'glacier', get label() { return t('names.gradGlacier'); }, colors: ['#E0EAFC', '#CFDEF3'], angle: 180 },
];
export const gradientById = (id: string) => GRADIENTS.find((g) => g.id === id);

/** Live (animated) wallpapers: drawn on the phone, gentle and slow; still when Reduce motion is on. */
export type LiveKind = 'aurora' | 'bubbles' | 'stars' | 'waves';
export interface LiveDef { id: string; label: string; kind: LiveKind; base: readonly [string, string]; tint: readonly string[] }
export const LIVES: readonly LiveDef[] = [
  { id: 'northern-lights', get label() { return t('names.liveNorthernLights'); }, kind: 'aurora', base: ['#06121F', '#0B0B14'], tint: ['#22D3EE', '#A78BFA', '#34D399'] },
  { id: 'maroon-glow', get label() { return t('names.liveMaroonGlow'); }, kind: 'aurora', base: ['#14060B', '#0F0F12'], tint: ['#B12A55', '#F7797D', '#7C3AED'] },
  { id: 'bubbles', get label() { return t('names.liveBubbles'); }, kind: 'bubbles', base: ['#0C1A2B', '#08111C'], tint: ['#38BDF8', '#A5F3FC'] },
  { id: 'fizz', get label() { return t('names.livePinkFizz'); }, kind: 'bubbles', base: ['#2A0D18', '#12060B'], tint: ['#FB7185', '#FBCFE8'] },
  { id: 'starry-night', get label() { return t('names.liveStarryNight'); }, kind: 'stars', base: ['#0B1026', '#05060F'], tint: ['#FFFFFF', '#FDE68A'] },
  { id: 'galaxy', get label() { return t('names.liveGalaxy'); }, kind: 'stars', base: ['#1E1433', '#07040F'], tint: ['#E9D5FF', '#93C5FD'] },
  { id: 'tide', get label() { return t('names.liveTide'); }, kind: 'waves', base: ['#0E2A3B', '#071621'], tint: ['#2DD4BF', '#0EA5E9'] },
  { id: 'lava', get label() { return t('names.liveLava'); }, kind: 'waves', base: ['#2A0A0A', '#120505'], tint: ['#F97316', '#EF4444'] },
];
export const liveById = (id: string) => LIVES.find((l) => l.id === id);

/** Photos: free to use (Unsplash licence), served by Lorem Picsum. Previews load when you open the category; the
 *  full picture is downloaded once, when you set it, and kept on the phone. */
export type PhotoCategory = 'featured' | 'nature' | 'vibrant';
/** `label` stays English: a saved photo choice is matched by it; `name` is shown */
export interface LibraryPhoto { picsum: number; label: string; readonly name: string; author: string; category: PhotoCategory }
export const LIBRARY_PHOTOS: readonly LibraryPhoto[] = [
  { picsum: 49, label: 'Santorini', get name() { return t('names.photoSantorini'); }, author: 'Margaret Barley', category: 'featured' },
  { picsum: 164, label: 'Canal town', get name() { return t('names.photoCanalTown'); }, author: 'Linh Nguyen', category: 'featured' },
  { picsum: 213, label: 'Pastel sea', get name() { return t('names.photoPastelSea'); }, author: 'Kelly Sikkema', category: 'featured' },
  { picsum: 110, label: 'Golden hour', get name() { return t('names.photoGoldenHour'); }, author: 'Kenneth Thewissen', category: 'featured' },
  { picsum: 174, label: 'Hot-air balloon', get name() { return t('names.photoHotAirBalloon'); }, author: 'Linh Nguyen', category: 'featured' },
  { picsum: 249, label: 'City bridge', get name() { return t('names.photoCityBridge'); }, author: 'Anders Jildén', category: 'featured' },
  { picsum: 259, label: 'Skyline', get name() { return t('names.photoSkyline'); }, author: 'Namphuong Van', category: 'featured' },
  { picsum: 266, label: 'Calm water', get name() { return t('names.photoCalmWater'); }, author: 'John Maravelakis', category: 'featured' },
  { picsum: 108, label: 'Palms', get name() { return t('names.photoPalms'); }, author: 'Florian Klauer', category: 'featured' },
  { picsum: 271, label: 'Ferry wake', get name() { return t('names.photoFerryWake'); }, author: 'Fré Sonneveld', category: 'featured' },
  { picsum: 162, label: 'Coastline', get name() { return t('names.photoCoastline'); }, author: 'Dillon McIntosh', category: 'featured' },
  { picsum: 218, label: 'Cliffs', get name() { return t('names.photoCliffs'); }, author: 'Monika Majkowska', category: 'featured' },
  { picsum: 10, label: 'Lakeside forest', get name() { return t('names.photoLakesideForest'); }, author: 'Paul Jarvis', category: 'nature' },
  { picsum: 15, label: 'Waterfall', get name() { return t('names.photoWaterfall'); }, author: 'Paul Jarvis', category: 'nature' },
  { picsum: 17, label: 'Forest path', get name() { return t('names.photoForestPath'); }, author: 'Paul Jarvis', category: 'nature' },
  { picsum: 28, label: 'Green valley', get name() { return t('names.photoGreenValley'); }, author: 'Jerry Adney', category: 'nature' },
  { picsum: 29, label: 'Mountains', get name() { return t('names.photoMountains'); }, author: 'Go Wild', category: 'nature' },
  { picsum: 112, label: 'Wheat field', get name() { return t('names.photoWheatField'); }, author: 'Zugr', category: 'nature' },
  { picsum: 128, label: 'Mountain lake', get name() { return t('names.photoMountainLake'); }, author: 'Matteo Minelli', category: 'nature' },
  { picsum: 152, label: 'Petunias', get name() { return t('names.photoPetunias'); }, author: 'Steven Spassov', category: 'nature' },
  { picsum: 159, label: 'Dew drop', get name() { return t('names.photoDewDrop'); }, author: 'Shyamanta Baruah', category: 'nature' },
  { picsum: 167, label: 'Autumn leaves', get name() { return t('names.photoAutumnLeaves'); }, author: 'petradr', category: 'nature' },
  { picsum: 216, label: 'Meadow trail', get name() { return t('names.photoMeadowTrail'); }, author: 'Paul Jarvis', category: 'nature' },
  { picsum: 231, label: 'Ridge', get name() { return t('names.photoRidge'); }, author: 'Aleksandra Boguslawska', category: 'nature' },
  { picsum: 235, label: 'Snow peak', get name() { return t('names.photoSnowPeak'); }, author: 'Paul E. Harrer', category: 'nature' },
  { picsum: 256, label: 'Alps', get name() { return t('names.photoAlps'); }, author: 'Sylwia Bartyzel', category: 'nature' },
  { picsum: 260, label: 'Pines', get name() { return t('names.photoPines'); }, author: 'Sylwia Bartyzel', category: 'nature' },
  { picsum: 227, label: 'Misty woods', get name() { return t('names.photoMistyWoods'); }, author: 'Andrea Boldizsar', category: 'nature' },
  { picsum: 56, label: 'Bokeh', get name() { return t('names.photoBokeh'); }, author: 'Sebastian Muller', category: 'vibrant' },
  { picsum: 223, label: 'City lights', get name() { return t('names.photoCityLights'); }, author: 'Maria Carrasco', category: 'vibrant' },
  { picsum: 54, label: 'Blue sky', get name() { return t('names.photoBlueSky'); }, author: 'Nicholas Swanson', category: 'vibrant' },
  { picsum: 106, label: 'Pink blossoms', get name() { return t('names.photoPinkBlossoms'); }, author: 'Arvee Marie', category: 'vibrant' },
  { picsum: 158, label: 'Concert', get name() { return t('names.photoConcert'); }, author: 'Daniel Robert', category: 'vibrant' },
  { picsum: 274, label: 'Neon street', get name() { return t('names.photoNeonStreet'); }, author: 'Wojtek Witkowski', category: 'vibrant' },
  { picsum: 63, label: 'Red cup', get name() { return t('names.photoRedCup'); }, author: 'Justin Leibow', category: 'vibrant' },
  { picsum: 124, label: 'Teal sea', get name() { return t('names.photoTealSea'); }, author: 'Anton Sulsky', category: 'vibrant' },
  { picsum: 133, label: 'Yellow garage', get name() { return t('names.photoYellowGarage'); }, author: 'Dietmar Becker', category: 'vibrant' },
  { picsum: 165, label: 'Summer field', get name() { return t('names.photoSummerField'); }, author: 'Linh Nguyen', category: 'vibrant' },
  { picsum: 247, label: 'Orange dune', get name() { return t('names.photoOrangeDune'); }, author: 'Georgia Dixon', category: 'vibrant' },
  { picsum: 261, label: 'Sand peak', get name() { return t('names.photoSandPeak'); }, author: 'Fabio Rose', category: 'vibrant' },
];
export const photoThumbUrl = (p: LibraryPhoto, w = 240, h = 400) => `https://picsum.photos/id/${p.picsum}/${w}/${h}`;
/** portrait, phone-sized: what gets downloaded and kept */
export const photoFullUrl = (p: LibraryPhoto) => `https://picsum.photos/id/${p.picsum}/1080/1920`;

export type WallpaperCategory = 'featured' | 'nature' | 'vibrant' | 'gradient' | 'live' | 'solid' | 'patterns';
export const CATEGORIES: readonly { key: WallpaperCategory; label: string }[] = [
  { key: 'featured', label: 'Featured' },
  { key: 'nature', label: 'Nature' },
  { key: 'live', label: 'Live' },
  { key: 'vibrant', label: 'Vibrant' },
  { key: 'gradient', label: 'Gradient' },
  { key: 'solid', label: 'Solid colours' },
  { key: 'patterns', label: 'Patterns' },
];

export type WallpaperChoice =
  | { kind: 'doodle' }
  | { kind: 'preset'; id: string }
  | { kind: 'solid'; color: string }
  | { kind: 'gradient'; id: string }
  | { kind: 'live'; id: string }
  /** a gallery photo, or a library photo once downloaded (`label` names the library photo) */
  | { kind: 'photo'; uri: string; label?: string };

export interface WallpaperSetting {
  choice: WallpaperChoice;
  /** black overlay 0 … MAX_DIM, applied in dark mode and on photos */
  dim: number;
}

export const MAX_DIM = 0.8;
export const PHOTO_DIM = 0.35;
export const DEFAULT_WALLPAPER: WallpaperSetting = { choice: { kind: 'doodle' }, dim: 0 };

export const clampDim = (n: number) => (Number.isFinite(n) ? Math.min(MAX_DIM, Math.max(0, Math.round(n * 100) / 100)) : 0);

export const presetById = (id: string) => PRESETS.find((p) => p.id === id);

/** The look for a non-photo choice (an unknown preset id falls back to the doodle). */
export function lookFor(choice: WallpaperChoice, scheme: WallpaperScheme): WallpaperLook {
  const p = choice.kind === 'preset' ? presetById(choice.id) ?? DOODLE : DOODLE;
  return p[scheme];
}

export function wallpaperLabel(choice: WallpaperChoice): string {
  if (choice.kind === 'photo') return (choice.label && LIBRARY_PHOTOS.find((p) => p.label === choice.label)?.name) || choice.label || t('names.wpCustomPhoto');
  if (choice.kind === 'solid') return SOLIDS.find((s) => s.color === choice.color)?.label ?? t('names.wpSolidColour');
  if (choice.kind === 'gradient') return gradientById(choice.id)?.label ?? t('names.wpGradient');
  if (choice.kind === 'live') return t('names.wpLiveName', { name: liveById(choice.id)?.label ?? t('names.wpLive') });
  if (choice.kind === 'preset') return presetById(choice.id)?.label ?? DOODLE.label;
  return DOODLE.label;
}

/** Whether the dimming slider applies: dark mode, or any photo. */
export const dimApplies = (choice: WallpaperChoice, scheme: WallpaperScheme) => scheme === 'dark' || choice.kind === 'photo';

/** The dim actually drawn (none on a light-mode preset or doodle). */
export const effectiveDim = (s: WallpaperSetting, scheme: WallpaperScheme) => (dimApplies(s.choice, scheme) ? clampDim(s.dim) : 0);

export function sameSetting(a: WallpaperSetting | null | undefined, b: WallpaperSetting | null | undefined) {
  if (!a || !b) return a === b;
  return a.dim === b.dim && JSON.stringify(a.choice) === JSON.stringify(b.choice);
}

/** App theme mode → the wallpaper's light/dark variant. */
export const wallpaperScheme = (mode: 'dark' | 'light'): WallpaperScheme => mode;

export function serializeWallpaper(s: WallpaperSetting): string {
  return JSON.stringify({ choice: s.choice, dim: clampDim(s.dim) });
}

/** Parse a stored value; anything malformed → null (= not set). */
export function parseWallpaper(raw: string | null | undefined): WallpaperSetting | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { choice?: Partial<WallpaperChoice> & { id?: unknown; uri?: unknown }; dim?: unknown };
    const c = v?.choice;
    const dim = clampDim(typeof v?.dim === 'number' ? v.dim : 0);
    if (c?.kind === 'doodle') return { choice: { kind: 'doodle' }, dim };
    if (c?.kind === 'preset' && typeof c.id === 'string' && presetById(c.id)) return { choice: { kind: 'preset', id: c.id }, dim };
    if (c?.kind === 'photo' && typeof c.uri === 'string' && c.uri.startsWith('file://')) {
      const label = typeof (c as { label?: unknown }).label === 'string' ? ((c as { label: string }).label).slice(0, 40) : undefined;
      return { choice: label ? { kind: 'photo', uri: c.uri, label } : { kind: 'photo', uri: c.uri }, dim };
    }
    const color = (c as { color?: unknown } | undefined)?.color;
    if (c?.kind === 'solid' && typeof color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(color)) return { choice: { kind: 'solid', color: color.toUpperCase() }, dim };
    if (c?.kind === 'gradient' && typeof c.id === 'string' && gradientById(c.id)) return { choice: { kind: 'gradient', id: c.id }, dim };
    if (c?.kind === 'live' && typeof c.id === 'string' && liveById(c.id)) return { choice: { kind: 'live', id: c.id }, dim };
    return null;
  } catch {
    return null;
  }
}

/** A chat's own override wins, then the global choice, then the default doodle. */
export const resolveWallpaper = (global: WallpaperSetting | null | undefined, override: WallpaperSetting | null | undefined): WallpaperSetting =>
  override ?? global ?? DEFAULT_WALLPAPER;

/** Photo files no longer referenced after a change (to delete from the Wallpapers folder). */
export function orphanedPhoto(prev: WallpaperSetting | null | undefined, next: WallpaperSetting | null | undefined, stillUsed: Iterable<string>): string | null {
  if (prev?.choice.kind !== 'photo') return null;
  const uri = prev.choice.uri;
  if (next?.choice.kind === 'photo' && next.choice.uri === uri) return null;
  for (const u of stillUsed) if (u === uri) return null;
  return uri;
}

/** CSS-style gradient angle (180 = top → bottom) → start / end points for a linear gradient. */
export function gradientPoints(angle: number): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const r = (angle * Math.PI) / 180;
  const sx = Math.sin(r) / 2;
  const cy = Math.cos(r) / 2;
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return { start: { x: round(0.5 - sx), y: round(0.5 + cy) }, end: { x: round(0.5 + sx), y: round(0.5 - cy) } };
}
