/**
 * Chat wallpaper renderer: a tileable SVG doodle / grid / dots pattern over a gradient, or a custom
 * photo, with an optional dimming overlay. Pure vector (react-native-svg), so it needs no image assets
 * and works offline. Memoised: it only redraws when the wallpaper itself changes, never while the user
 * types or scrolls.
 */
import React, { useId } from 'react';
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Pattern, Rect, Stop } from 'react-native-svg';
import { LinearGradient as ExpoGradient } from 'expo-linear-gradient';
import { effectiveDim, gradientById, gradientPoints, liveById, lookFor, type WallpaperLook, type WallpaperScheme, type WallpaperSetting } from '@/lib/wallpaper';
import { LiveWallpaper } from './LiveWallpaper';

/* ---------------- doodle icons (24×24 line art) ---------------- */
const ICONS = {
  chat: 'M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-4 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M7.5 10h9 M7.5 13h5.5',
  plane: 'M21 3 10.5 13.5 M21 3l-6.5 18-4-7.5L3 9.5 21 3z',
  music: 'M9 17.5V5.5l11-2v12 M9 17.5a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0z M20 15.5a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0z',
  lock: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z M8 11V7.5a4 4 0 0 1 8 0V11 M12 15v2.5',
  shield: 'M12 21.5s7.5-3.5 7.5-9.5V5.5L12 2.5 4.5 5.5V12c0 6 7.5 9.5 7.5 9.5z M8.8 12l2.3 2.3 4.2-4.5',
  camera: 'M4 8h3l1.8-2.5h6.4L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z M15.5 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z',
  phone: 'M6 3.5h3l1.6 4.4-2 1.3a10.5 10.5 0 0 0 6.2 6.2l1.3-2 4.4 1.6v3a1.5 1.5 0 0 1-1.6 1.5C10.7 19 5 13.3 4.5 5.1A1.5 1.5 0 0 1 6 3.5z',
  coffee: 'M4.5 10h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5v-5z M15.5 11.5h1.5a2.25 2.25 0 0 1 0 4.5h-1.5 M8 3.5c-.8 1 .8 2 0 3 M11.5 3.5c-.8 1 .8 2 0 3',
  star: 'M12 3.5l2.5 5.2 5.7.8-4.1 4 1 5.6L12 16.4l-5.1 2.7 1-5.6-4.1-4 5.7-.8z',
  sparkle: 'M12 4v5 M12 15v5 M4 12h5 M15 12h5',
  ring: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
} as const;
type IconName = keyof typeof ICONS | 'dots';

/** Tile: 4 × 4 staggered slots that wrap seamlessly (columns 55 apart, rows 52 apart). */
const TILE_W = 220;
const TILE_H = 208;
const LAYOUT: IconName[][] = [
  ['chat', 'music', 'camera', 'star'],
  ['plane', 'lock', 'coffee', 'dots'],
  ['phone', 'sparkle', 'shield', 'music'],
  ['ring', 'chat', 'star', 'camera'],
];
const TILTS = [-14, 9, -6, 16, 4, -11, 12, -3, -9, 7, -16, 10, 3, -7, 14, -12];
const SLOTS = LAYOUT.flatMap((row, r) =>
  row.map((name, c) => ({ name, x: c * 55 + (r % 2 ? 27.5 : 0), y: 8 + r * 52, tilt: TILTS[r * 4 + c] })),
);
/** tiny geometric dots between the icons */
const SPECKS = [
  [41, 34], [151, 30], [96, 84], [206, 86], [18, 140], [128, 136], [69, 190], [179, 192],
] as const;

function DoodleTile({ ink, opacity }: { ink: string; opacity: number }) {
  return (
    <G stroke={ink} strokeOpacity={opacity} fill="none" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      {SLOTS.map((s, i) =>
        s.name === 'dots' ? (
          <G key={i} transform={`translate(${s.x} ${s.y})`} fill={ink} fillOpacity={opacity} stroke="none">
            <Circle cx={6} cy={12} r={1.8} />
            <Circle cx={12} cy={12} r={1.8} />
            <Circle cx={18} cy={12} r={1.8} />
          </G>
        ) : (
          <Path key={i} d={ICONS[s.name]} transform={`translate(${s.x} ${s.y}) rotate(${s.tilt} 12 12)`} />
        ),
      )}
      <G fill={ink} fillOpacity={opacity} stroke="none">
        {SPECKS.map(([x, y], i) => <Circle key={i} cx={x} cy={y} r={i % 2 ? 1.6 : 2.2} />)}
      </G>
    </G>
  );
}

function PatternTile({ look }: { look: WallpaperLook }) {
  if (look.pattern === 'grid') return <Path d="M28 0H0V28" stroke={look.ink} strokeOpacity={look.inkOpacity} strokeWidth={1} fill="none" />;
  if (look.pattern === 'dots') return <Circle cx={11} cy={11} r={1.5} fill={look.ink} fillOpacity={look.inkOpacity} />;
  return <DoodleTile ink={look.ink} opacity={look.inkOpacity} />;
}

const tileSize = (look: WallpaperLook) => (look.pattern === 'grid' ? [28, 28] : look.pattern === 'dots' ? [22, 22] : [TILE_W, TILE_H]);

/** Gradient + pattern as one SVG. `scale` shrinks the pattern for small thumbnails. */
const VectorWallpaper = React.memo(function VectorWallpaper({ look, scale = 1 }: { look: WallpaperLook; scale?: number }) {
  // ids must be unique per instance (several thumbnails on one screen) and valid in url(#…)
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [w, h] = tileSize(look);
  return (
    <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
      <Defs>
        <LinearGradient id={`g${uid}`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={look.colors[0]} />
          <Stop offset="1" stopColor={look.colors[1]} />
        </LinearGradient>
        {look.pattern ? (
          <Pattern id={`p${uid}`} patternUnits="userSpaceOnUse" width={w * scale} height={h * scale}>
            <G scale={scale}>
              <PatternTile look={look} />
            </G>
          </Pattern>
        ) : null}
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={`url(#g${uid})`} />
      {look.pattern ? <Rect x="0" y="0" width="100%" height="100%" fill={`url(#p${uid})`} /> : null}
    </Svg>
  );
});

function GradientFill({ id }: { id: string }) {
  const g = gradientById(id)!;
  const { start, end } = gradientPoints(g.angle);
  return <ExpoGradient colors={g.colors as unknown as [string, string, ...string[]]} start={start} end={end} style={StyleSheet.absoluteFill} />;
}

interface Props {
  setting: WallpaperSetting;
  scheme: WallpaperScheme;
  /** pattern scale (thumbnails use ~0.5) */
  scale?: number;
  /** live wallpapers hold still (thumbnails) */
  still?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** Fills its parent (absolutely positioned); place it first inside the chat's container. */
export const ChatWallpaper = React.memo(function ChatWallpaper({ setting, scheme, scale, style, still }: Props) {
  const dim = effectiveDim(setting, scheme);
  const { choice } = setting;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: 'hidden', backgroundColor: scheme === 'dark' ? '#0F0F12' : '#ECE5DD' }, style]}>
      {choice.kind === 'photo' ? (
        <Image source={{ uri: choice.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors />
      ) : choice.kind === 'solid' ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: choice.color }]} />
      ) : choice.kind === 'gradient' && gradientById(choice.id) ? (
        <GradientFill id={choice.id} />
      ) : choice.kind === 'live' && liveById(choice.id) ? (
        <LiveWallpaper def={liveById(choice.id)!} still={still} />
      ) : (
        <VectorWallpaper look={lookFor(choice, scheme)} scale={scale} />
      )}
      {dim > 0 ? <View style={[StyleSheet.absoluteFill, { backgroundColor: `rgba(0,0,0,${dim})` }]} /> : null}
    </View>
  );
});
