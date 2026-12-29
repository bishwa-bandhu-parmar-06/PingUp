import React, { useMemo, useState } from 'react';
import { Image, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import Svg, { Circle, Ellipse, Line, Path, Rect } from 'react-native-svg';
import * as ImagePicker from 'expo-image-picker';
import { CirclePlus, HelpCircle, Image as ImageIcon, MapPin, Music, Search, Smile, Sticker, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { withSystemUi } from '@/lib/appLock';
import { ALL_REACTIONS, EMOJI } from '@/lib/emoji';
import { colors, fonts } from '@/theme';
import { t as tr } from '@/i18n';

/* ---------------- what can be stuck on a photo ---------------- */
export type ShapeId = 'arrow' | 'circle' | 'square' | 'thought' | 'speech' | 'callout';
export type CardId = 'time' | 'clock' | 'location' | 'question' | 'reaction' | 'addyours' | 'music';
export const SHAPES: ShapeId[] = ['arrow', 'circle', 'square', 'thought', 'speech', 'callout'];
const SHAPE_LABEL: Record<ShapeId, string> = { arrow: 'Arrow', circle: 'Circle', square: 'Square', thought: 'Thought bubble', speech: 'Speech bubble', callout: 'Callout' };
const SHAPE_KEY = {
  arrow: 'msgScreens.shapeArrow', circle: 'msgScreens.shapeCircle', square: 'msgScreens.shapeSquare',
  thought: 'msgScreens.shapeThought', speech: 'msgScreens.shapeSpeech', callout: 'msgScreens.shapeCallout',
} as const satisfies Record<ShapeId, string>;
/** shapes start mint (WhatsApp) — tap one to cycle its colour */
export const SHAPE_COLORS = ['#3EE6A0', '#FFFFFF', '#FF3B30', '#FFCC00', '#2979FF', '#E040FB', '#000000'];
const FILL = '#FFFDE7';

/** "5:32 pm" */
export function clockLabel(d = new Date()): string {
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** An outline / bubble shape, `size` points wide. */
export function ShapeSticker({ id, color, size }: { id: ShapeId; color: string; size: number }) {
  const s = size;
  const w = Math.max(3, s * 0.045);
  if (id === 'arrow') {
    return (
      <Svg width={s} height={s} viewBox="0 0 100 100">
        <Line x1={8} y1={92} x2={88} y2={12} stroke={color} strokeWidth={7} strokeLinecap="round" />
        <Path d="M50 12 L88 12 L88 50" stroke={color} strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </Svg>
    );
  }
  if (id === 'circle') return <Svg width={s} height={s}><Circle cx={s / 2} cy={s / 2} r={s / 2 - w} stroke={color} strokeWidth={w} fill="none" /></Svg>;
  if (id === 'square') return <Svg width={s} height={s}><Rect x={w} y={w} width={s - 2 * w} height={s - 2 * w} stroke={color} strokeWidth={w} fill="none" /></Svg>;
  if (id === 'thought') {
    return (
      <Svg width={s} height={s * 0.8} viewBox="0 0 100 80">
        <Path d="M22 48 C6 48 6 26 22 26 C22 10 44 8 50 18 C58 6 80 10 78 24 C96 24 96 48 78 48 C76 60 56 62 50 54 C42 64 22 60 22 48 Z" fill={FILL} stroke={color} strokeWidth={3} />
        <Ellipse cx={22} cy={64} rx={6} ry={4.5} fill={FILL} stroke={color} strokeWidth={2.5} />
        <Ellipse cx={12} cy={74} rx={3.5} ry={2.8} fill={FILL} stroke={color} strokeWidth={2} />
      </Svg>
    );
  }
  if (id === 'speech') {
    return (
      <Svg width={s} height={s * 0.72} viewBox="0 0 100 72">
        <Path d="M50 4 C76 4 96 16 96 32 C96 48 76 60 50 60 C44 60 38 59 33 58 L18 68 L22 54 C10 49 4 41 4 32 C4 16 24 4 50 4 Z" fill={FILL} stroke={color} strokeWidth={3.5} strokeLinejoin="round" />
      </Svg>
    );
  }
  return (
    <Svg width={s} height={s * 0.82} viewBox="0 0 100 82">
      <Path d="M10 4 H90 Q96 4 96 10 V52 Q96 58 90 58 H40 L22 78 L26 58 H10 Q4 58 4 52 V10 Q4 4 10 4 Z" fill={FILL} stroke={color} strokeWidth={3.5} strokeLinejoin="round" />
    </Svg>
  );
}

/** A little analog clock showing `hm` ("17:32"). */
function ClockFace({ hm, size }: { hm: string; size: number }) {
  const [h, m] = hm.split(':').map((n) => parseInt(n, 10) || 0);
  const c = size / 2;
  const hand = (deg: number, len: number) => {
    const r = ((deg - 90) * Math.PI) / 180;
    return { x2: c + Math.cos(r) * len, y2: c + Math.sin(r) * len };
  };
  return (
    <Svg width={size} height={size}>
      <Circle cx={c} cy={c} r={c - 1.5} fill="#fff" stroke="#ddd" strokeWidth={1.5} />
      {[0, 3, 6, 9].map((i) => {
        const p = hand(i * 30, c * 0.8);
        return <Circle key={i} cx={p.x2} cy={p.y2} r={size * 0.018} fill="#555" />;
      })}
      <Line x1={c} y1={c} {...hand((h % 12) * 30 + m * 0.5, c * 0.48)} stroke="#222" strokeWidth={size * 0.045} strokeLinecap="round" />
      <Line x1={c} y1={c} {...hand(m * 6, c * 0.72)} stroke="#E53935" strokeWidth={size * 0.03} strokeLinecap="round" />
      <Circle cx={c} cy={c} r={size * 0.035} fill="#E53935" />
    </Svg>
  );
}

/** A white "card" sticker: time, clock, location, question, reaction, add yours, music. */
export function CardSticker({ card, text, boxW }: { card: CardId; text: string; boxW: number }) {
  const f = boxW / 390;
  const pill = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8 * f, backgroundColor: '#fff', borderRadius: 14 * f, paddingHorizontal: 14 * f, paddingVertical: 9 * f };
  if (card === 'clock') return <ClockFace hm={text} size={86 * f} />;
  if (card === 'time') {
    const [t, ap] = text.split(' ');
    return (
      <View style={pill}>
        <AppText style={{ fontFamily: fonts.medium, fontSize: 38 * f, lineHeight: 44 * f }} color="#111">{t}</AppText>
        <AppText style={{ fontFamily: fonts.medium, fontSize: 18 * f, marginTop: 12 * f }} color="#111">{ap}</AppText>
      </View>
    );
  }
  if (card === 'location' || card === 'music') {
    const Icon = card === 'location' ? MapPin : Music;
    return (
      <View style={[pill, { maxWidth: boxW * 0.8 }]}>
        <Icon size={20 * f} color={card === 'location' ? '#E53935' : '#7C3AED'} fill={card === 'location' ? '#E53935' : 'transparent'} />
        <AppText numberOfLines={1} style={{ fontFamily: fonts.semibold, fontSize: 17 * f, flexShrink: 1 }} color="#111">{text}</AppText>
      </View>
    );
  }
  if (card === 'reaction') {
    return (
      <View style={[pill, { flexDirection: 'column', paddingHorizontal: 18 * f, paddingVertical: 12 * f }]}>
        <AppText style={{ fontSize: 44 * f, lineHeight: 52 * f }}>{text}</AppText>
        <View style={{ width: 90 * f, height: 6 * f, borderRadius: 3 * f, backgroundColor: '#E5E7EB', marginTop: 6 * f }}>
          <View style={{ width: '55%', height: '100%', borderRadius: 3 * f, backgroundColor: '#F59E0B' }} />
        </View>
      </View>
    );
  }
  // question · add yours: a prompt card
  const ask = card === 'question';
  return (
    <View style={{ width: boxW * 0.62, backgroundColor: '#fff', borderRadius: 16 * f, overflow: 'hidden', alignItems: 'center' }}>
      <View style={{ width: '100%', alignItems: 'center', paddingVertical: 10 * f, backgroundColor: ask ? '#7C3AED' : '#111' }}>
        {ask ? <HelpCircle size={22 * f} color="#fff" /> : <AppText style={{ fontFamily: fonts.bold, fontSize: 14 * f }} color="#fff">{tr('misc.stickerAddYours')}</AppText>}
      </View>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 17 * f, textAlign: 'center', paddingHorizontal: 12 * f, paddingTop: 10 * f }} color="#111">{text}</AppText>
      <View style={{ margin: 12 * f, alignSelf: 'stretch', borderRadius: 10 * f, backgroundColor: '#F3F4F6', paddingVertical: 9 * f, alignItems: 'center' }}>
        <AppText style={{ fontSize: 13 * f }} color="#6B7280">{ask ? tr('misc.stickerReplyMine') : tr('misc.stickerReplyYours')}</AppText>
      </View>
    </View>
  );
}

/** A photo stuck on the photo (white border). */
export function ImageSticker({ uri, aspect, boxW, onLoad }: { uri: string; aspect: number; boxW: number; onLoad?: () => void }) {
  const w = boxW * 0.42;
  const h = w / Math.max(0.3, Math.min(3, aspect || 1));
  return (
    <View style={{ padding: 4, backgroundColor: '#fff', borderRadius: 10 }}>
      <Image source={{ uri }} style={{ width: w, height: h, borderRadius: 7 }} resizeMode="cover" onLoad={onLoad} />
    </View>
  );
}

/* ---------------- the sheet ---------------- */
export type StickerPick =
  | { type: 'emoji'; text: string }
  | { type: 'shape'; shape: ShapeId }
  | { type: 'card'; card: CardId; text: string }
  | { type: 'image'; uri: string; aspect: number };

const EMOJI_STICKERS = [...new Set([...ALL_REACTIONS, ...EMOJI, '⭐', '🌸', '🌈', '☀️', '🌙', '⚡', '🎂', '🎁', '🍕', '☕', '⚽', '🏆', '🚀', '📍', '✅', '❌', '❓', '👀', '💬', '😎', '🤩', '😇', '🥰', '🤯', '😴', '🤝', '✌️', '👋', '🫶'])];
/** a few words per emoji so search finds the common ones */
const EMOJI_WORDS: Record<string, string> = {
  '❤️': 'love heart red', '😂': 'laugh lol funny tears', '😍': 'love eyes heart', '😮': 'wow surprised', '😢': 'sad cry tear', '🙏': 'thanks please pray',
  '💀': 'skull dead death laugh lol funny', '👍': 'like ok yes thumbs', '🔥': 'fire hot lit', '🎉': 'party celebrate congrats', '😎': 'cool sunglasses', '🥰': 'love hearts', '😇': 'angel halo',
  '🤩': 'star struck wow', '🤯': 'mind blown', '😴': 'sleep tired', '🤝': 'deal handshake', '✌️': 'peace victory', '👋': 'hi hello bye wave',
  '🫶': 'heart hands love', '⭐': 'star', '🌸': 'flower blossom', '🌈': 'rainbow', '☀️': 'sun sunny', '🌙': 'moon night', '⚡': 'lightning zap',
  '🎂': 'birthday cake', '🎁': 'gift present', '🍕': 'pizza food', '☕': 'coffee tea', '⚽': 'football soccer', '🏆': 'trophy win', '🚀': 'rocket launch',
  '📍': 'pin location', '✅': 'done check yes', '❌': 'no cross wrong', '❓': 'question', '👀': 'eyes look', '💬': 'chat speech', '💯': 'hundred perfect',
};
const CHIPS: { card: CardId | 'photo'; label: 'msgScreens.chipAddYours' | 'msgScreens.chipLocation' | 'common.photo' | 'msgScreens.chipMusic' | 'msgScreens.chipQuestion' | 'msgScreens.chipReaction' | null; words: string }[] = [
  { card: 'addyours', label: 'msgScreens.chipAddYours', words: 'add yours prompt' },
  { card: 'time', label: null, words: 'time clock now' },
  { card: 'clock', label: null, words: 'clock time analog' },
  { card: 'location', label: 'msgScreens.chipLocation', words: 'location place where map' },
  { card: 'photo', label: 'common.photo', words: 'photo picture image gallery' },
  { card: 'music', label: 'msgScreens.chipMusic', words: 'music song audio' },
  { card: 'question', label: 'msgScreens.chipQuestion', words: 'question ask' },
  { card: 'reaction', label: 'msgScreens.chipReaction', words: 'reaction emoji slider' },
];
/** stickers used this session, newest first (the "Recent" row) */
const recentStore = { list: [] as string[] };
const rememberEmoji = (e: string) => { recentStore.list = [e, ...recentStore.list.filter((x) => x !== e)].slice(0, 16); };
const REACTION_CHOICES = ['😍', '😂', '💀', '😮', '🔥', '😢', '👏', '🥰', '💯'];

function Chip({ label, icon, onPress, children }: { label: string; icon?: React.ReactNode; onPress: () => void; children?: React.ReactNode }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: pressed ? '#E5E7EB' : '#fff', borderRadius: 14, paddingHorizontal: 16, height: 50 })}>
      {icon}
      {children ?? <AppText style={{ fontFamily: fonts.medium, fontSize: 17 }} color="#111">{label}</AppText>}
    </Pressable>
  );
}

/** Stickers sheet: an emoji tab and a stickers tab with shapes, recents and search. */
export function StickerPicker({ visible, onPick, onMusic, onClose }: { visible: boolean; onPick: (p: StickerPick) => void; onMusic?: () => void; onClose: () => void }) {
  const [tab, setTab] = useState<'emoji' | 'stickers'>('stickers');
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const [prompt, setPrompt] = useState<null | 'location' | 'question' | 'addyours' | 'reaction'>(null);
  const [draft, setDraft] = useState('');
  const now = new Date();
  const hm = `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`;
  const t = q.trim().toLowerCase();
  const recent = recentStore.list;

  const emojis = useMemo(() => (t ? EMOJI_STICKERS.filter((e) => (EMOJI_WORDS[e] ?? '').includes(t) || e === t) : EMOJI_STICKERS), [t]);
  // Music only where the editor can add a song (status); elsewhere the chip would do nothing
  const chips = (t ? CHIPS.filter((c) => c.words.includes(t)) : CHIPS).filter((c) => c.card !== 'music' || !!onMusic);
  /** the photo picker couldn't open / read the photo: said in the sheet instead of failing silently */
  const [photoError, setPhotoError] = useState(false);
  const shapes = t ? SHAPES.filter((s) => SHAPE_LABEL[s].toLowerCase().includes(t) || tr(SHAPE_KEY[s]).toLowerCase().includes(t) || 'shapes'.includes(t)) : SHAPES;

  const pick = (p: StickerPick) => {
    if (p.type === 'emoji') rememberEmoji(p.text);
    setQ('');
    setSearching(false);
    onPick(p);
  };
  const choose = async (c: CardId | 'photo') => {
    if (c === 'time') return pick({ type: 'card', card: 'time', text: clockLabel(now) });
    if (c === 'clock') return pick({ type: 'card', card: 'clock', text: hm });
    if (c === 'music') {
      onClose();
      return onMusic?.();
    }
    if (c === 'photo') {
      setPhotoError(false);
      // a Vaanio-opened system screen: App lock's "Immediately" mustn't lock behind it
      const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8, exif: false })).catch(() => null);
      if (!r) return setPhotoError(true);
      const a = !r.canceled ? r.assets[0] : undefined;
      if (a?.uri) pick({ type: 'image', uri: a.uri, aspect: a.width && a.height ? a.width / a.height : 1 });
      else if (!r.canceled) setPhotoError(true);
      return;
    }
    setDraft(c === 'question' ? tr('msgScreens.askMeQuestion') : c === 'addyours' ? '' : c === 'reaction' ? '😍' : '');
    setPrompt(c);
  };
  const finishPrompt = () => {
    const text = draft.trim();
    if (!prompt) return;
    if (!text) return setPrompt(null);
    pick({ type: 'card', card: prompt, text });
    setPrompt(null);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={() => (prompt ? setPrompt(null) : onClose())} statusBarTranslucent>
      <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel={tr('msgScreens.closeStickers')} />
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '78%', backgroundColor: 'rgba(18,18,22,0.99)', borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: 10 }}>
        <View style={{ alignSelf: 'center', width: 38, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.3)', marginBottom: 10 }} />
        {/* 🔍 · [ 🙂 | 🗒 ] */}
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 12, marginBottom: 12 }}>
          {searching ? (
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.1)', paddingHorizontal: 14 }}>
              <Search size={18} color={colors.textSecondary} />
              <TextInput value={q} onChangeText={setQ} autoFocus placeholder={tr(tab === 'emoji' ? 'msgScreens.searchEmoji' : 'msgScreens.searchStickers')} placeholderTextColor="rgba(255,255,255,0.5)" style={{ flex: 1, color: '#fff', fontFamily: fonts.regular, fontSize: 16 }} accessibilityLabel={tr('msgScreens.searchStickers')} />
              <Pressable onPress={() => { setQ(''); setSearching(false); }} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('msgScreens.closeSearch')}><X size={18} color="#fff" /></Pressable>
            </View>
          ) : (
            <>
              <Pressable onPress={() => setSearching(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.search')}><Search size={24} color="#fff" /></Pressable>
              <View style={{ flex: 1, flexDirection: 'row', height: 46, borderRadius: 23, borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)', overflow: 'hidden', marginRight: 36 }} accessibilityRole="tablist">
                {(['emoji', 'stickers'] as const).map((k) => (
                  <Pressable key={k} onPress={() => setTab(k)} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} accessibilityLabel={tr(k === 'emoji' ? 'msgScreens.emoji' : 'msgScreens.stickers')}
                    style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: tab === k ? 'rgba(255,255,255,0.14)' : 'transparent' }}>
                    {k === 'emoji' ? <Smile size={24} color="#fff" /> : <Sticker size={24} color="#fff" />}
                  </Pressable>
                ))}
              </View>
            </>
          )}
        </View>

        <ScrollView contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          {tab === 'stickers' ? (
            <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 12, paddingHorizontal: 14 }}>
                {chips.map((c) =>
                  c.card === 'time' ? (
                    <Chip key="time" label={tr('msgScreens.timeSticker', { time: clockLabel(now) })} onPress={() => void choose('time')}>
                      <AppText style={{ fontFamily: fonts.medium, fontSize: 24 }} color="#111">{clockLabel(now).split(' ')[0]} <AppText style={{ fontSize: 15 }} color="#111">{clockLabel(now).split(' ')[1]}</AppText></AppText>
                    </Chip>
                  ) : c.card === 'clock' ? (
                    <Pressable key="clock" onPress={() => void choose('clock')} accessibilityRole="button" accessibilityLabel={tr('msgScreens.clockSticker')}><ClockFace hm={hm} size={56} /></Pressable>
                  ) : (
                    <Chip key={c.card} label={c.label ? tr(c.label) : ''} onPress={() => void choose(c.card)}
                      icon={c.card === 'addyours' ? <CirclePlus size={22} color="#16A34A" /> : c.card === 'location' ? <MapPin size={22} color="#16A34A" fill="#16A34A" /> : c.card === 'photo' ? <ImageIcon size={22} color="#16A34A" /> : c.card === 'music' ? <Music size={22} color="#16A34A" /> : c.card === 'question' ? <HelpCircle size={22} color="#16A34A" /> : <Smile size={22} color="#16A34A" />} />
                  ),
                )}
              </View>
              {photoError ? <AppText variant="caption" color="#FCA5A5" style={{ textAlign: 'center', paddingTop: 10 }}>{tr('msgScreens.photosOpenFailed')}</AppText> : null}
              {shapes.length ? (
                <>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 16, paddingHorizontal: 18, paddingTop: 24, paddingBottom: 10 }} color={colors.textSecondary}>{tr('msgScreens.shapes')}</AppText>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 8, gap: 4 }}>
                    {shapes.map((s) => (
                      <Pressable key={s} onPress={() => pick({ type: 'shape', shape: s })} accessibilityRole="button" accessibilityLabel={tr('msgScreens.addShape', { shape: tr(SHAPE_KEY[s]) })}
                        style={({ pressed }) => ({ width: '19%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: pressed ? 'rgba(255,255,255,0.1)' : 'transparent' })}>
                        <ShapeSticker id={s} color={SHAPE_COLORS[0]} size={58} />
                      </Pressable>
                    ))}
                  </View>
                </>
              ) : null}
              {recent.length && !t ? (
                <>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 16, paddingHorizontal: 18, paddingTop: 22, paddingBottom: 6 }} color={colors.textSecondary}>{tr('msgScreens.recent')}</AppText>
                  <EmojiGrid list={recent} onPick={(e) => pick({ type: 'emoji', text: e })} />
                </>
              ) : null}
              {t && !chips.length && !shapes.length ? <AppText color={colors.textSecondary} style={{ textAlign: 'center', paddingTop: 30 }}>{tr('msgScreens.noStickersMatch', { q: q.trim() })}</AppText> : null}
            </>
          ) : (
            <>
              {recent.length && !t ? (
                <>
                  <AppText style={{ fontFamily: fonts.semibold, paddingHorizontal: 18, paddingBottom: 6 }} color={colors.textSecondary}>{tr('msgScreens.recent')}</AppText>
                  <EmojiGrid list={recent} onPick={(e) => pick({ type: 'emoji', text: e })} />
                </>
              ) : null}
              <AppText style={{ fontFamily: fonts.semibold, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 6 }} color={colors.textSecondary}>{tr(t ? 'msgScreens.results' : 'msgScreens.emoji')}</AppText>
              {emojis.length ? <EmojiGrid list={emojis} onPick={(e) => pick({ type: 'emoji', text: e })} /> : <AppText color={colors.textSecondary} style={{ textAlign: 'center', paddingTop: 30 }}>{tr('msgScreens.noEmojiMatch', { q: q.trim() })}</AppText>}
            </>
          )}
        </ScrollView>
      </View>

      {/* Location / Question / Add yours / Reaction: what it says */}
      {prompt ? (
        <KeyboardAvoidingView behavior="padding" style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'center', padding: 24 }]}>
          <View style={{ backgroundColor: colors.surface, borderRadius: 20, padding: 18, gap: 14 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 17 }}>
              {tr(prompt === 'location' ? 'msgScreens.whereAreYou' : prompt === 'question' ? 'msgScreens.yourQuestion' : prompt === 'addyours' ? 'msgScreens.addYoursPrompt' : 'msgScreens.pickReaction')}
            </AppText>
            {prompt === 'reaction' ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {REACTION_CHOICES.map((e) => (
                  <Pressable key={e} onPress={() => setDraft(e)} accessibilityRole="radio" accessibilityState={{ checked: draft === e }} accessibilityLabel={e}
                    style={{ width: 50, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', backgroundColor: draft === e ? colors.accentTint : colors.raised }}>
                    <AppText style={{ fontSize: 28 }}>{e}</AppText>
                  </Pressable>
                ))}
              </View>
            ) : (
              <TextInput
                value={draft}
                onChangeText={(v) => setDraft(v.slice(0, prompt === 'location' ? 60 : 100))}
                autoFocus
                placeholder={tr(prompt === 'location' ? 'msgScreens.locationExample' : prompt === 'addyours' ? 'msgScreens.addYoursExample' : 'msgScreens.askMeQuestion')}
                placeholderTextColor={colors.textTertiary}
                selectionColor={colors.accentText}
                style={{ color: colors.text, fontFamily: fonts.regular, fontSize: 16, borderRadius: 12, backgroundColor: colors.raised, paddingHorizontal: 14, paddingVertical: 12 }}
                accessibilityLabel={tr('msgScreens.stickerText')}
              />
            )}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 18 }}>
              <Pressable onPress={() => setPrompt(null)} accessibilityRole="button" hitSlop={8}><AppText color={colors.textSecondary} style={{ fontFamily: fonts.semibold }}>{tr('common.cancel')}</AppText></Pressable>
              <Pressable onPress={finishPrompt} accessibilityRole="button" hitSlop={8}><AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{tr('common.add')}</AppText></Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      ) : null}
    </Modal>
  );
}

function EmojiGrid({ list, onPick }: { list: string[]; onPick: (e: string) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 10 }}>
      {list.map((e) => (
        <Pressable key={e} onPress={() => onPick(e)} accessibilityRole="button" accessibilityLabel={tr('msgScreens.addEmoji', { emoji: e })}
          style={({ pressed }) => ({ width: '14.28%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: pressed ? 'rgba(255,255,255,0.1)' : 'transparent' })}>
          <AppText style={{ fontSize: 32, lineHeight: 40 }}>{e}</AppText>
        </Pressable>
      ))}
    </View>
  );
}
