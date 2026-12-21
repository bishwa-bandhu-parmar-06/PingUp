import React, { useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Check, ImagePlus } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Chip } from '@/components/Controls';
import { ChatWallpaper } from '@/components/Wallpaper';
import {
  CATEGORIES, DOODLE, GRADIENTS, LIBRARY_PHOTOS, LIVES, PRESETS, SOLIDS, photoThumbUrl,
  type LibraryPhoto, type WallpaperCategory, type WallpaperChoice, type WallpaperScheme,
} from '@/lib/wallpaper';
import { downloadLibraryPhoto } from '@/lib/wallpaperLibrary';
import { colors, radii } from '@/theme';

const same = (a: WallpaperChoice, b: WallpaperChoice) => {
  if (a.kind === 'photo' && b.kind === 'photo') return !!a.label && a.label === b.label || a.uri === b.uri;
  return JSON.stringify(a) === JSON.stringify(b);
};

/**
 * The wallpaper library: Featured · Nature · Live · Vibrant · Gradient · Solid colours · Patterns, plus
 * your own photo from the gallery. `onPick` gets the choice (library photos are downloaded first).
 */
export function WallpaperPicker({ value, scheme, onPick, onError }: {
  value: WallpaperChoice;
  scheme: WallpaperScheme;
  onPick: (c: WallpaperChoice) => void;
  onError: (text: string) => void;
}) {
  const [cat, setCat] = useState<WallpaperCategory>('featured');
  const [loading, setLoading] = useState<number | null>(null);

  const pickGallery = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, exif: false }).catch(() => null);
    const uri = r && !r.canceled ? r.assets[0]?.uri : undefined;
    if (uri) onPick({ kind: 'photo', uri });
  };
  const pickPhoto = async (p: LibraryPhoto) => {
    if (loading !== null) return;
    setLoading(p.picsum);
    const c = await downloadLibraryPhoto(p);
    setLoading(null);
    if (c) onPick(c);
    else onError('Couldn’t download this wallpaper. Check your connection.');
  };

  const photoTiles = (category: LibraryPhoto['category']) => LIBRARY_PHOTOS.filter((p) => p.category === category).map((p) => (
    <Tile key={p.picsum} label={p.label} sub={p.author} selected={value.kind === 'photo' && value.label === p.label} onPress={() => void pickPhoto(p)}>
      <Image source={{ uri: photoThumbUrl(p) }} style={{ width: '100%', height: '100%', backgroundColor: colors.raised }} resizeMode="cover" accessibilityIgnoresInvertColors />
      {loading === p.picsum ? <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.45)' }}><ActivityIndicator color="#FFFFFF" /></View> : null}
    </Tile>
  ));

  let tiles: React.ReactNode;
  if (cat === 'featured') {
    tiles = [
      ...photoTiles('featured').slice(0, 6),
      ...[LIVES[0], LIVES[4]].map((l) => <ChoiceTile key={l.id} label={l.label} choice={{ kind: 'live', id: l.id }} value={value} scheme={scheme} onPick={onPick} live />),
      ...[GRADIENTS[1], GRADIENTS[6], GRADIENTS[3]].map((g) => <ChoiceTile key={g.id} label={g.label} choice={{ kind: 'gradient', id: g.id }} value={value} scheme={scheme} onPick={onPick} />),
      ...photoTiles('featured').slice(6),
      <ChoiceTile key="doodle" label={DOODLE.label} choice={{ kind: 'doodle' }} value={value} scheme={scheme} onPick={onPick} />,
    ];
  } else if (cat === 'nature' || cat === 'vibrant') {
    tiles = photoTiles(cat);
  } else if (cat === 'live') {
    tiles = LIVES.map((l) => <ChoiceTile key={l.id} label={l.label} choice={{ kind: 'live', id: l.id }} value={value} scheme={scheme} onPick={onPick} live />);
  } else if (cat === 'gradient') {
    tiles = GRADIENTS.map((g) => <ChoiceTile key={g.id} label={g.label} choice={{ kind: 'gradient', id: g.id }} value={value} scheme={scheme} onPick={onPick} />);
  } else if (cat === 'solid') {
    tiles = SOLIDS.map((s) => <ChoiceTile key={s.color} label={s.label} choice={{ kind: 'solid', color: s.color }} value={value} scheme={scheme} onPick={onPick} small />);
  } else {
    tiles = [
      <ChoiceTile key="doodle" label={DOODLE.label} choice={{ kind: 'doodle' }} value={value} scheme={scheme} onPick={onPick} />,
      ...PRESETS.map((p) => <ChoiceTile key={p.id} label={p.label} choice={{ kind: 'preset', id: p.id }} value={value} scheme={scheme} onPick={onPick} />),
    ];
  }

  const galleryPhoto = value.kind === 'photo' && !value.label ? value.uri : null;
  return (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingVertical: 4 }}>
        {CATEGORIES.map((c) => <Chip key={c.key} label={c.label} active={cat === c.key} onPress={() => setCat(c.key)} />)}
      </ScrollView>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16, paddingTop: 12 }}>
        <Tile label="My photos" sub="From gallery" selected={!!galleryPhoto} onPress={() => void pickGallery()} small={cat === 'solid'}>
          {galleryPhoto ? <Image source={{ uri: galleryPhoto }} style={{ width: '100%', height: '100%' }} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
          <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: galleryPhoto ? 'rgba(0,0,0,0.35)' : colors.surface }}>
            <ImagePlus size={24} color={galleryPhoto ? '#FFFFFF' : colors.text} />
          </View>
        </Tile>
        {tiles}
      </View>
      {cat === 'featured' || cat === 'nature' || cat === 'vibrant' ? (
        <AppText variant="micro" color={colors.textTertiary} style={{ paddingHorizontal: 16, paddingTop: 12 }}>
          Photos from Unsplash photographers (free licence) via Lorem Picsum. Downloaded when you choose one.
        </AppText>
      ) : null}
    </View>
  );
}

function ChoiceTile({ label, choice, value, scheme, onPick, live, small }: { label: string; choice: WallpaperChoice; value: WallpaperChoice; scheme: WallpaperScheme; onPick: (c: WallpaperChoice) => void; live?: boolean; small?: boolean }) {
  return (
    <Tile label={label} selected={same(choice, value)} onPress={() => onPick(choice)} small={small} badge={live ? 'LIVE' : undefined}>
      <ChatWallpaper setting={{ choice, dim: 0 }} scheme={scheme} scale={0.55} still />
    </Tile>
  );
}

function Tile({ label, sub, selected, onPress, children, small, badge }: { label: string; sub?: string; selected: boolean; onPress: () => void; children: React.ReactNode; small?: boolean; badge?: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={sub ? `${label}, photo by ${sub}` : label} accessibilityState={{ selected }}
      style={{ width: small ? '22%' : '30.5%', flexGrow: 0 }}>
      <View style={{ aspectRatio: small ? 1 : 0.6, borderRadius: radii.tile, overflow: 'hidden', borderWidth: 2, borderColor: selected ? colors.accentText : colors.border }}>
        {children}
        {badge ? (
          <View style={{ position: 'absolute', left: 6, top: 6, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 6, paddingHorizontal: 5, paddingVertical: 1 }}>
            <AppText variant="micro" color="#FFFFFF" fixed>{badge}</AppText>
          </View>
        ) : null}
        {selected ? (
          <View style={{ position: 'absolute', top: 6, right: 6, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
            <Check size={13} color="#FFFFFF" strokeWidth={3} />
          </View>
        ) : null}
      </View>
      <AppText variant="caption" numberOfLines={1} color={selected ? colors.text : colors.textSecondary} style={{ marginTop: 5, textAlign: 'center' }}>{label}</AppText>
    </Pressable>
  );
}
