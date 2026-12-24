import React, { useEffect, useId, useMemo, useState } from 'react';
import { Image, PanResponder, View, type GestureResponderEvent, type PanResponderGestureState } from 'react-native';
import Svg, { Defs, Image as SvgImage, Mask, Path, Rect } from 'react-native-svg';
import { AppText } from '@/components/AppText';
import { BRUSH_WIDTH as BRUSH_W, smoothPath, type BrushId, type Points } from '@/lib/editorMath';
import { nowMs } from '@/lib/time';
import { fonts } from '@/theme';
import { t as tr } from '@/i18n';
import { CardSticker, ImageSticker, ShapeSticker, type CardId, type ShapeId } from './Stickers';

export interface Stroke { id: string; points: Points; color: string; /** fraction of the photo's width */ width: number; brush: BrushId }
export interface Overlay {
  id: string;
  /** shape: an outline / bubble · card: time, clock, location, question… · image: a photo on the photo */
  type: 'emoji' | 'text' | 'shape' | 'card' | 'image';
  text: string;
  /** centre, in photo units (0..1) */
  x: number;
  y: number;
  scale: number;
  /** degrees */
  rotate: number;
  color: string;
  /** text: 0 plain · 1 on a colour box · 2 bold */
  style: 0 | 1 | 2;
  /** text: typeface (TEXT_FONTS) and alignment */
  font?: TextFont;
  align?: 'left' | 'center' | 'right';
  shape?: ShapeId;
  card?: CardId;
  /** image stickers */
  uri?: string;
  aspect?: number;
}

/** Typefaces for text on photos (the bundled Inter / Montserrat plus Android's own families). */
export type TextFont = 'classic' | 'serif' | 'italic' | 'heading' | 'mono' | 'condensed' | 'casual' | 'cursive';
export const TEXT_FONTS: { id: TextFont; label: string; style: { fontFamily: string; fontStyle?: 'italic'; fontWeight?: 'bold' } }[] = [
  { id: 'classic', get label() { return tr('misc.fontClassic'); }, style: { fontFamily: fonts.semibold } },
  { id: 'serif', get label() { return tr('misc.fontSerif'); }, style: { fontFamily: 'serif' } },
  { id: 'italic', get label() { return tr('misc.fontItalic'); }, style: { fontFamily: 'serif', fontStyle: 'italic' } },
  { id: 'heading', get label() { return tr('misc.fontBold'); }, style: { fontFamily: fonts.display } },
  { id: 'mono', get label() { return tr('misc.fontTypewriter'); }, style: { fontFamily: 'monospace', fontWeight: 'bold' } },
  { id: 'condensed', get label() { return tr('misc.fontCondensed'); }, style: { fontFamily: 'sans-serif-condensed', fontWeight: 'bold' } },
  { id: 'casual', get label() { return tr('misc.fontCasual'); }, style: { fontFamily: 'casual' } },
  { id: 'cursive', get label() { return tr('misc.fontScript'); }, style: { fontFamily: 'cursive' } },
];
export const textFontStyle = (f?: TextFont) => (TEXT_FONTS.find((x) => x.id === f) ?? TEXT_FONTS[0]).style;
export interface PhotoEdit { strokes: Stroke[]; overlays: Overlay[] }
export const emptyEdit = (): PhotoEdit => ({ strokes: [], overlays: [] });
export const hasMarks = (e?: PhotoEdit) => !!e && (e.strokes.length > 0 || e.overlays.length > 0);

/** a getter for the newest props, for gesture handlers that must not be rebuilt mid-gesture */
export function useLatest<T>(value: T): () => T {
  const [box] = useState(() => {
    let v = value;
    return { get: () => v, set: (n: T) => { v = n; } };
  });
  useEffect(() => box.set(value));
  return box.get;
}

let seq = 0;
export const editId = (p: string) => `${p}${nowMs().toString(36)}${++seq}`;

/** text overlays: readable on any photo / on their colour box */
const contrastOn = (c: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#000000' : '#FFFFFF';
};

export function OverlayBody({ o, boxW, onLoad }: { o: Overlay; boxW: number; /** an image sticker's picture is there */ onLoad?: () => void }) {
  if (o.type === 'emoji') return <AppText style={{ fontSize: boxW * 0.14, lineHeight: boxW * 0.17 }}>{o.text}</AppText>;
  if (o.type === 'shape') return <ShapeSticker id={o.shape ?? 'circle'} color={o.color} size={boxW * 0.32} />;
  if (o.type === 'card') return <CardSticker card={o.card ?? 'location'} text={o.text} boxW={boxW} />;
  if (o.type === 'image' && o.uri) return <ImageSticker uri={o.uri} aspect={o.aspect ?? 1} boxW={boxW} onLoad={onLoad} />;
  const size = boxW * 0.07;
  const boxed = o.style === 1;
  /** style 2: on a see-through dark box (older edits without a font: bold heading) */
  const glass = o.style === 2 && !!o.font;
  const face = o.font ? textFontStyle(o.font) : { fontFamily: o.style === 2 ? fonts.headingBold : fonts.semibold };
  return (
    <View style={boxed ? { backgroundColor: o.color, borderRadius: size * 0.35, paddingHorizontal: size * 0.4, paddingVertical: size * 0.15 } : glass ? { backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: size * 0.35, paddingHorizontal: size * 0.4, paddingVertical: size * 0.15 } : undefined}>
      <AppText
        style={{
          fontSize: size, lineHeight: size * 1.25, textAlign: o.align ?? 'center', maxWidth: boxW * 0.86,
          ...face,
          ...(boxed || glass ? null : { textShadowColor: 'rgba(0,0,0,0.55)', textShadowRadius: size * 0.12, textShadowOffset: { width: 0, height: 1 } }),
        }}
        color={boxed ? contrastOn(o.color) : o.color}
      >
        {o.text}
      </AppText>
    </View>
  );
}

const TRASH_ZONE = 110;

/** One sticker / text: drag with a finger, pinch to resize and twist to turn, tap (text) to edit. */
function OverlayItem({ o, box, interactive, onChange, onTap, onDrag, onDelete, onLoad }: {
  o: Overlay; box: { width: number; height: number }; interactive: boolean;
  onChange: (id: string, patch: Partial<Overlay>) => void; onTap: (id: string) => void;
  onDrag: (state: null | { overTrash: boolean }) => void; onDelete: (id: string) => void;
  onLoad?: (id: string) => void;
}) {
  // the gesture reads the latest values without being rebuilt mid-drag
  const latest = useLatest({ o, box, onChange, onTap, onDrag, onDelete });
  const responder = useMemo(() => {
    const g = { n: 0, x0: 0, y0: 0, s0: 1, r0: 0, d0: 1, a0: 0, cx0: 0, cy0: 0, t0: 0, moved: false };
    const two = (e: GestureResponderEvent) => {
      const [a, b] = e.nativeEvent.touches;
      const dx = b.pageX - a.pageX;
      const dy = b.pageY - a.pageY;
      return { d: Math.max(1, Math.hypot(dx, dy)), a: (Math.atan2(dy, dx) * 180) / Math.PI, cx: (a.pageX + b.pageX) / 2, cy: (a.pageY + b.pageY) / 2 };
    };
    const baseline = (e: GestureResponderEvent, s: PanResponderGestureState) => {
      const { o: cur } = latest();
      g.n = e.nativeEvent.touches.length;
      g.x0 = cur.x; g.y0 = cur.y; g.s0 = cur.scale; g.r0 = cur.rotate;
      if (g.n >= 2) { const t = two(e); g.d0 = t.d; g.a0 = t.a; g.cx0 = t.cx; g.cy0 = t.cy; }
      else { g.cx0 = s.moveX || e.nativeEvent.pageX; g.cy0 = s.moveY || e.nativeEvent.pageY; }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e, s) => { baseline(e, s); g.t0 = nowMs(); g.moved = false; },
      onPanResponderMove: (e, s) => {
        const { box: b, onChange: change, onDrag: drag, o: cur } = latest();
        if (e.nativeEvent.touches.length !== g.n) baseline(e, s);
        if (g.n >= 2) {
          const t = two(e);
          g.moved = true;
          change(cur.id, {
            scale: Math.max(0.3, Math.min(6, (g.s0 * t.d) / g.d0)),
            rotate: g.r0 + (t.a - g.a0),
            x: g.x0 + (t.cx - g.cx0) / b.width,
            y: g.y0 + (t.cy - g.cy0) / b.height,
          });
          return;
        }
        const dx = e.nativeEvent.pageX - g.cx0;
        const dy = e.nativeEvent.pageY - g.cy0;
        if (!g.moved && Math.hypot(dx, dy) < 6) return;
        g.moved = true;
        change(cur.id, { x: g.x0 + dx / b.width, y: g.y0 + dy / b.height });
        drag({ overTrash: e.nativeEvent.pageY > trashTop() });
      },
      onPanResponderRelease: (e) => {
        const { onDrag: drag, onDelete: del, onTap: tap, o: cur } = latest();
        drag(null);
        if (!g.moved && nowMs() - g.t0 < 300) return tap(cur.id);
        if (g.n < 2 && e.nativeEvent.pageY > trashTop()) del(cur.id);
      },
      onPanResponderTerminate: () => latest().onDrag(null),
    });
  }, [latest]);
  const big = Math.max(box.width, box.height) * 2;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: o.x * box.width - big / 2, top: o.y * box.height - big / 2, width: big, height: big, alignItems: 'center', justifyContent: 'center' }}>
      <View
        {...(interactive ? responder.panHandlers : null)}
        pointerEvents={interactive ? 'auto' : 'none'}
        accessibilityRole={interactive ? 'adjustable' : undefined}
        accessibilityLabel={o.type === 'emoji' ? tr('msgScreens.stickerA11y', { text: o.text }) : tr('msgScreens.textA11y', { text: o.text })}
        accessibilityHint={interactive ? tr('msgScreens.overlayHint') : undefined}
        style={{ padding: 8, transform: [{ rotate: `${o.rotate}deg` }, { scale: o.scale }] }}
      >
        <OverlayBody o={o} boxW={box.width} onLoad={onLoad ? () => onLoad(o.id) : undefined} />
      </View>
    </View>
  );
}

/** the bin shows at the bottom of the screen while a sticker / text is dragged */
let screenHeight = 800;
export const setEditorScreenHeight = (h: number) => { screenHeight = h; };
const trashTop = () => screenHeight - TRASH_ZONE;

/** The photo with everything on it, sized `box` (points). Used twice: on screen (interactive) and as the hidden
 *  full-size copy that is flattened into the file that gets sent / saved. */
export function EditCanvas({
  uri, box, edit, pixelUri, mode = 'none', brush = 'medium', color = '#FF3B30',
  onStroke, onOverlayChange, onOverlayTap, onOverlayDrag, onOverlayDelete, onTap, onImageLoad, onStickerLoad,
}: {
  uri: string; box: { width: number; height: number }; edit: PhotoEdit; pixelUri?: string | null;
  /** draw: finger paints · move: stickers / text can be moved · none: just shows */
  mode?: 'draw' | 'move' | 'none'; brush?: BrushId; color?: string;
  onStroke?: (s: Stroke) => void;
  onOverlayChange?: (id: string, patch: Partial<Overlay>) => void;
  onOverlayTap?: (id: string) => void;
  onOverlayDrag?: (state: null | { overTrash: boolean }) => void;
  onOverlayDelete?: (id: string) => void;
  /** a tap on the photo itself (outside stickers) */
  onTap?: () => void;
  /** the photo has been drawn (the export waits for it) */
  onImageLoad?: () => void;
  /** an image sticker's picture has loaded (the export waits for all of them) */
  onStickerLoad?: (id: string) => void;
}) {
  const maskId = `blur${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [live, setLive] = useState<Points>([]);
  const props = useLatest({ box, brush, color, onStroke, onTap });
  const draw = useMemo(() => {
    const g = { lx: -1, ly: -1, pts: [] as Points, t0: 0 };
    const at = (e: GestureResponderEvent): [number, number] => {
      const { box: b } = props();
      return [Math.max(0, Math.min(1, e.nativeEvent.locationX / b.width)), Math.max(0, Math.min(1, e.nativeEvent.locationY / b.height))];
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        const [x, y] = at(e);
        g.pts = [x, y]; g.lx = x; g.ly = y; g.t0 = nowMs();
        setLive(g.pts);
      },
      onPanResponderMove: (e) => {
        if (e.nativeEvent.touches.length > 1) return;
        const [x, y] = at(e);
        // ~1.5 pt between points keeps paths light
        if (Math.hypot((x - g.lx) * props().box.width, (y - g.ly) * props().box.height) < 1.5) return;
        g.lx = x; g.ly = y;
        g.pts = [...g.pts, x, y];
        setLive(g.pts);
      },
      onPanResponderRelease: () => {
        const { brush: br, color: c, onStroke: done } = props();
        if (g.pts.length) done?.({ id: editId('s'), points: g.pts, color: c, width: BRUSH_W[br], brush: br });
        g.pts = [];
        setLive([]);
      },
      onPanResponderTerminate: () => { g.pts = []; setLive([]); },
    });
  }, [props]);
  const tapper = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderRelease: (_, s) => { if (Math.hypot(s.dx, s.dy) < 8) props().onTap?.(); },
  }), [props]);

  const W = box.width;
  const H = box.height;
  const pen = edit.strokes.filter((s) => s.brush !== 'blur');
  const blur = edit.strokes.filter((s) => s.brush === 'blur');
  const liveStroke: Stroke | null = live.length ? { id: 'live', points: live, color, width: BRUSH_W[brush], brush } : null;
  if (liveStroke?.brush === 'blur') blur.push(liveStroke);
  else if (liveStroke) pen.push(liveStroke);

  return (
    <View collapsable={false} style={{ width: W, height: H, overflow: 'hidden', backgroundColor: uri ? '#000' : 'transparent' }}>
      {/* no uri: a see-through layer (drawn over a video) */}
      {uri ? <Image source={{ uri }} style={{ width: W, height: H }} resizeMode="stretch" accessibilityIgnoresInvertColors onLoad={onImageLoad} /> : null}
      <Svg width={W} height={H} style={{ position: 'absolute', left: 0, top: 0 }} pointerEvents="none">
        {/* a solid dark band hides what's under the blur brush: all there is without a mosaic in this build, and
            under the mosaic too, so nothing shows if that isn't drawn */}
        {blur.map((s) => <Path key={s.id} d={smoothPath(s.points, W, H)} stroke="#202024" strokeWidth={s.width * W} strokeLinecap="round" strokeLinejoin="round" fill="none" />)}
        {blur.length && pixelUri ? (
          <>
            <Defs>
              <Mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={W} height={H}>
                <Rect x={0} y={0} width={W} height={H} fill="#000" />
                {blur.map((s) => <Path key={s.id} d={smoothPath(s.points, W, H)} stroke="#fff" strokeWidth={s.width * W} strokeLinecap="round" strokeLinejoin="round" fill="none" />)}
              </Mask>
            </Defs>
            <SvgImage href={{ uri: pixelUri }} x={0} y={0} width={W} height={H} preserveAspectRatio="none" mask={`url(#${maskId})`} />
          </>
        ) : null}
        {pen.map((s) => <Path key={s.id} d={smoothPath(s.points, W, H)} stroke={s.color} strokeWidth={Math.max(1, s.width * W)} strokeLinecap="round" strokeLinejoin="round" fill="none" />)}
      </Svg>
      {mode === 'move' && onTap ? <View {...tapper.panHandlers} style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }} /> : null}
      {edit.overlays.map((o) => (
        <OverlayItem
          key={o.id}
          o={o}
          box={box}
          interactive={mode === 'move'}
          onChange={onOverlayChange ?? noop}
          onTap={onOverlayTap ?? noop}
          onDrag={onOverlayDrag ?? noop}
          onDelete={onOverlayDelete ?? noop}
          onLoad={onStickerLoad}
        />
      ))}
      {mode === 'draw' ? <View {...draw.panHandlers} style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }} accessibilityLabel={tr('msgScreens.drawingArea')} /> : null}
    </View>
  );
}
const noop = () => {};
