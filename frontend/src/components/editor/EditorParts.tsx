import React, { createContext, useContext, useMemo, useState } from 'react';
import { Image, KeyboardAvoidingView, Modal, PanResponder, Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path, Rect } from 'react-native-svg';
import { AlignCenter, AlignLeft, AlignRight, RotateCw, Type } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { BRUSH_WIDTH, type BrushId, colorAt, dragCorner, dragSquareCorner, type NormRect, SLIDER_COLORS } from '@/lib/editorMath';
import { colors, fonts } from '@/theme';
import { OverlayBody, TEXT_FONTS, textFontStyle, useLatest, type Overlay, type TextFont } from './EditCanvas';
import { t as tr } from '@/i18n';

/** Active buttons, selected swatches and the view-once badge use the Vaanio accent. */
export const EDIT_ACCENT = colors.accent;

const ButtonSize = createContext(46);
/** The editor's top bar: with many tools on a small phone the buttons get smaller, so none is off the screen. */
export function EditorBar({ top, children }: { top: number; children: React.ReactNode }) {
  const { width } = useWindowDimensions();
  // one child is the spacer
  const n = Math.max(1, React.Children.toArray(children).length - 1);
  return (
    <ButtonSize.Provider value={Math.min(46, Math.floor((width - 20 - 6 * n) / n))}>
      <View style={{ position: 'absolute', top, left: 10, right: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>{children}</View>
    </ButtonSize.Provider>
  );
}

/** Round dark button of the editor's top bar */
export function EditorButton({ label, onPress, children, active, disabled }: { label: string; onPress: () => void; children: React.ReactNode; active?: boolean; disabled?: boolean }) {
  const size = useContext(ButtonSize);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!active }}
      style={({ pressed }) => ({
        width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.4 : 1,
        backgroundColor: active ? EDIT_ACCENT : pressed ? 'rgba(60,60,66,0.95)' : 'rgba(22,22,26,0.72)',
      })}
    >
      {children}
    </Pressable>
  );
}

/* ---------------- colour bar ---------------- */
const BAR_H = 300;
/** WhatsApp's vertical colour bar: drag or tap; a bubble shows the colour and brush size while dragging. */
export function ColorSlider({ t, onChange, brushPx }: { t: number; onChange: (t: number) => void; brushPx: number }) {
  const [dragging, setDragging] = useState(false);
  const latest = useLatest({ t, onChange });
  const responder = useMemo(() => {
    const g = { y0: 0 };
    const set = (y: number) => latest().onChange(Math.max(0, Math.min(1, y / BAR_H)));
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => { g.y0 = e.nativeEvent.locationY; set(g.y0); setDragging(true); },
      onPanResponderMove: (_, s) => set(g.y0 + s.dy),
      onPanResponderRelease: () => setDragging(false),
      onPanResponderTerminate: () => setDragging(false),
    });
  }, [latest]);
  const color = colorAt(t);
  const y = t * BAR_H;
  const dot = Math.max(10, Math.min(46, brushPx));
  return (
    <View style={{ width: 44, height: BAR_H, alignItems: 'center' }}>
      <View
        {...responder.panHandlers}
        accessibilityRole="adjustable"
        accessibilityLabel={tr('msgScreens.drawingColour')}
        accessibilityValue={{ text: color }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => onChange(Math.max(0, Math.min(1, t + (e.nativeEvent.actionName === 'increment' ? 1 : -1) / (SLIDER_COLORS.length - 1))))}
        style={{ width: 44, height: BAR_H, alignItems: 'center' }}
      >
        <LinearGradient pointerEvents="none" colors={[...SLIDER_COLORS]} style={{ width: 12, height: BAR_H, borderRadius: 6, borderWidth: 1, borderColor: 'rgba(255,255,255,0.5)' }} />
        <View pointerEvents="none" style={{ position: 'absolute', top: y - 11, width: 22, height: 22, borderRadius: 11, borderWidth: 3, borderColor: colors.white, backgroundColor: color, elevation: 3 }} />
      </View>
      {dragging ? (
        <View pointerEvents="none" style={{ position: 'absolute', right: 52, top: y - dot / 2 - 8, width: dot + 16, height: dot + 16, borderRadius: (dot + 16) / 2, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color, borderWidth: 1, borderColor: 'rgba(255,255,255,0.6)' }} />
        </View>
      ) : null}
    </View>
  );
}

/* ---------------- brushes ---------------- */
const SQUIGGLE = 'M5 21 C 9 6, 14 6, 15 14 S 21 24, 25 8';
function BrushIcon({ id, color }: { id: BrushId; color: string }) {
  if (id === 'blur') {
    const cells = [];
    for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) if ((r + c) % 2 === 0) cells.push(<Rect key={`${r}${c}`} x={3 + c * 5} y={3 + r * 5} width={5} height={5} fill={color} />);
    return <Svg width={30} height={30}>{cells}</Svg>;
  }
  const w = id === 'thin' ? 1.6 : id === 'medium' ? 3.4 : 6;
  return <Svg width={30} height={30}><Path d={SQUIGGLE} stroke={color} strokeWidth={w} strokeLinecap="round" fill="none" /></Svg>;
}
const BRUSH_LABEL = { thin: 'msgScreens.brushThin', medium: 'msgScreens.brushMarker', thick: 'msgScreens.brushThick', blur: 'msgScreens.brushBlur' } as const satisfies Record<BrushId, string>;
export function BrushBar({ value, onChange }: { value: BrushId; onChange: (b: BrushId) => void }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center' }}>
      {(Object.keys(BRUSH_WIDTH) as BrushId[]).map((b) => (
        <Pressable
          key={b}
          onPress={() => onChange(b)}
          accessibilityRole="radio"
          accessibilityLabel={tr(BRUSH_LABEL[b])}
          accessibilityState={{ selected: value === b }}
          style={{ width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', backgroundColor: value === b ? 'rgba(255,255,255,0.22)' : 'transparent' }}
        >
          <BrushIcon id={b} color={colors.white} />
        </Pressable>
      ))}
    </View>
  );
}

/* ---------------- text ---------------- */
const STYLE_NAME = ['msgScreens.stylePlain', 'msgScreens.styleColour', 'msgScreens.styleDarkBox'] as const;
const ALIGNS = ['center', 'left', 'right'] as const;
const ALIGN_NAME = { center: 'msgScreens.alignCenter', left: 'msgScreens.alignLeft', right: 'msgScreens.alignRight' } as const;
const FONT_NAME = {
  classic: 'msgScreens.fontClassic', serif: 'msgScreens.fontSerif', italic: 'msgScreens.fontItalic', heading: 'msgScreens.fontBold',
  mono: 'msgScreens.fontTypewriter', condensed: 'msgScreens.fontCondensed', casual: 'msgScreens.fontCasual', cursive: 'msgScreens.fontScript',
} as const satisfies Record<TextFont, string>;
const CORNER_NAME = { tl: 'msgScreens.cornerTl', tr: 'msgScreens.cornerTr', bl: 'msgScreens.cornerBl', br: 'msgScreens.cornerBr' } as const;
type TextResult = Pick<Overlay, 'text' | 'color' | 'style' | 'font' | 'align'>;
/** Full-screen text entry over the dimmed photo (WhatsApp): Done · alignment · A (style) along the top, the colour
 *  bar on the right, typefaces along the bottom above the keyboard. */
export function TextComposer({ initial, boxW, onDone, onCancel }: { initial: Overlay | null; boxW: number; onDone: (o: TextResult) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial?.text ?? '');
  const [color, setColor] = useState(initial?.color ?? '#FFFFFF');
  const [t, setT] = useState(0);
  const [style, setStyle] = useState<Overlay['style']>(initial?.style ?? 0);
  const [font, setFont] = useState<TextFont>(initial?.font ?? 'classic');
  const [align, setAlign] = useState<(typeof ALIGNS)[number]>(initial?.align ?? 'center');
  const preview: Overlay = { id: 'p', type: 'text', text: text || ' ', x: 0, y: 0, scale: 1, rotate: 0, color, style, font, align };
  const AlignIcon = align === 'left' ? AlignLeft : align === 'right' ? AlignRight : AlignCenter;
  const done = () => (text.trim() ? onDone({ text: text.trim(), color, style, font, align }) : onCancel());
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel} statusBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: 44, paddingHorizontal: 14, gap: 10 }}>
          <Pressable onPress={done} accessibilityRole="button" accessibilityLabel={tr('common.done')}
            style={{ paddingHorizontal: 22, height: 44, borderRadius: 22, backgroundColor: 'rgba(22,22,26,0.85)', justifyContent: 'center' }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={colors.white}>{tr('common.done')}</AppText>
          </Pressable>
          <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'center', gap: 12, marginRight: 70 }}>
            <EditorButton label={tr('msgScreens.alignmentLabel', { value: tr(ALIGN_NAME[align]) })} onPress={() => setAlign(ALIGNS[(ALIGNS.indexOf(align) + 1) % ALIGNS.length])}>
              <AlignIcon size={21} color={colors.white} />
            </EditorButton>
            <EditorButton label={tr('msgScreens.textStyleLabel', { value: tr(STYLE_NAME[style]) })} onPress={() => setStyle(((style + 1) % 3) as Overlay['style'])} active={style !== 0}>
              <Type size={20} color={colors.white} />
            </EditorButton>
          </View>
        </View>
        <View style={{ flex: 1, flexDirection: 'row' }}>
          <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 20 }}>
            {/* what it will look like, with the real input laid over it */}
            <View pointerEvents="none" style={{ opacity: text ? 1 : 0, alignItems: align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center' }}><OverlayBody o={preview} boxW={boxW} /></View>
            <TextInput
              value={text}
              onChangeText={(v) => setText(v.slice(0, 200))}
              autoFocus
              multiline
              placeholder={tr('msgScreens.addText')}
              placeholderTextColor="rgba(255,255,255,0.6)"
              accessibilityLabel={tr('msgScreens.textOnPhoto')}
              style={[{ position: 'absolute', left: 20, right: 20, textAlign: align, color: 'transparent', fontSize: boxW * 0.07 }, textFontStyle(font)]}
              selectionColor={EDIT_ACCENT}
            />
          </View>
          <View style={{ width: 44, paddingTop: 30, alignItems: 'center' }}>
            <ColorSlider t={t} onChange={(v) => { setT(v); setColor(colorAt(v)); }} brushPx={10} />
          </View>
        </View>
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingHorizontal: 10, paddingVertical: 12 }} style={{ flexGrow: 0 }} accessibilityRole="radiogroup">
          {TEXT_FONTS.map((f) => {
            const on = f.id === font;
            return (
              <Pressable key={f.id} onPress={() => setFont(f.id)} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={tr('msgScreens.fontLabel', { font: tr(FONT_NAME[f.id]) })}
                style={{ width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? colors.white : 'rgba(22,22,26,0.8)' }}>
                <AppText style={[{ fontSize: 18 }, f.style]} color={on ? '#000' : colors.white}>Aa</AppText>
              </Pressable>
            );
          })}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/* ---------------- crop & rotate ---------------- */
const HANDLE = 34;
type Corner = 'tl' | 'tr' | 'bl' | 'br';
/** The photo with a crop box: drag a corner to resize, the middle to move; Rotate turns the photo. */
export function CropStage({ uri, box, rect, onRect, onRotate, onReset, onCancel, onDone, busy, square }: {
  uri: string; box: { width: number; height: number }; rect: NormRect; onRect: (r: NormRect) => void;
  onRotate: () => void; onReset: () => void; onCancel: () => void; onDone: () => void; busy: boolean;
  /** profile photo / group icon: the crop stays square */
  square?: boolean;
}) {
  const latest = useLatest({ rect, box, onRect, square });
  const make = (which: Corner | 'move') => {
    const g = { start: rect };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => { g.start = latest().rect; },
      onPanResponderMove: (_, s) => {
        const { box: b, onRect: set, square: sq } = latest();
        const dx = s.dx / b.width;
        const dy = s.dy / b.height;
        const start = g.start;
        if (which === 'move') set({ ...start, x: Math.max(0, Math.min(1 - start.w, start.x + dx)), y: Math.max(0, Math.min(1 - start.h, start.y + dy)) });
        else set(sq ? dragSquareCorner(start, which, dx, dy, b.width / b.height) : dragCorner(start, which, dx, dy));
      },
    });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handlers = useMemo(() => ({ tl: make('tl'), tr: make('tr'), bl: make('bl'), br: make('br'), move: make('move') }), [latest]);
  const L = rect.x * box.width;
  const T = rect.y * box.height;
  const W = rect.w * box.width;
  const H = rect.h * box.height;
  const shade = 'rgba(0,0,0,0.6)';
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: box.width, height: box.height }}>
          <Image source={{ uri }} style={{ width: box.width, height: box.height }} resizeMode="stretch" />
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, height: T, backgroundColor: shade }} />
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: T + H, bottom: 0, backgroundColor: shade }} />
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, width: L, top: T, height: H, backgroundColor: shade }} />
          <View pointerEvents="none" style={{ position: 'absolute', left: L + W, right: 0, top: T, height: H, backgroundColor: shade }} />
          <View {...handlers.move.panHandlers} accessibilityLabel={tr('msgScreens.cropArea')} style={{ position: 'absolute', left: L, top: T, width: W, height: H, borderWidth: 1.5, borderColor: colors.white }}>
            {/* rule of thirds */}
            {[1, 2].map((i) => <View key={`v${i}`} pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: (W * i) / 3, width: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.5)' }} />)}
            {[1, 2].map((i) => <View key={`h${i}`} pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: (H * i) / 3, height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.5)' }} />)}
          </View>
          {(['tl', 'tr', 'bl', 'br'] as Corner[]).map((c) => (
            <View
              key={c}
              {...handlers[c].panHandlers}
              accessibilityLabel={tr(CORNER_NAME[c])}
              style={{
                position: 'absolute', width: HANDLE, height: HANDLE,
                left: (c[1] === 'l' ? L : L + W) - HANDLE / 2, top: (c[0] === 't' ? T : T + H) - HANDLE / 2,
                alignItems: 'center', justifyContent: 'center',
              }}
            >
              <View style={{ width: 18, height: 18, borderColor: colors.white, borderTopWidth: c[0] === 't' ? 4 : 0, borderBottomWidth: c[0] === 'b' ? 4 : 0, borderLeftWidth: c[1] === 'l' ? 4 : 0, borderRightWidth: c[1] === 'r' ? 4 : 0, transform: [{ translateX: c[1] === 'l' ? 4 : -4 }, { translateY: c[0] === 't' ? 4 : -4 }] }} />
            </View>
          ))}
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingVertical: 14 }}>
        <Pressable onPress={onCancel} accessibilityRole="button" hitSlop={8}><AppText style={{ fontFamily: fonts.semibold }} color={colors.white}>{tr('common.cancel')}</AppText></Pressable>
        <View style={{ flexDirection: 'row', gap: 14 }}>
          <EditorButton label={tr('msgScreens.rotate90')} onPress={onRotate} disabled={busy}><RotateCw size={20} color={colors.white} /></EditorButton>
          <Pressable onPress={onReset} accessibilityRole="button" style={{ height: 46, justifyContent: 'center', paddingHorizontal: 8 }}><AppText color={colors.white}>{tr('msgScreens.reset')}</AppText></Pressable>
        </View>
        <Pressable onPress={onDone} disabled={busy} accessibilityRole="button" hitSlop={8}><AppText style={{ fontFamily: fonts.semibold }} color={busy ? colors.textTertiary : colors.accentText}>{tr('common.done')}</AppText></Pressable>
      </View>
    </View>
  );
}
