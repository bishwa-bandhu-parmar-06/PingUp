import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Modal, PanResponder, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as DocumentPicker from 'expo-document-picker';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { ArrowLeft, ArrowRight, FolderOpen, Music, Pause, Play, Search, Star, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { useLatest } from '@/components/editor/EditCanvas';
import { t, type TKey } from '@/i18n';
import { waveFor } from '@/lib/voiceWave';
import { MAX_SONG_BYTES, MUSIC_CLIPS, clampStart, rememberSong, songFromFileName, songMime, songTime, toggleStar, useSavedSongs, type MusicClip, type Song } from '@/lib/statusMusic';
import { useApp } from '@/store/AppStore';
import type { StatusMusicPick } from '@/store/live';
import { withSystemUi } from '@/lib/appLock';
import { colors, fonts } from '@/theme';

type Tab = 'recent' | 'starred';
const TABS: { key: Tab; label: TKey }[] = [
  { key: 'recent', label: 'status.tabRecent' },
  { key: 'starred', label: 'status.tabStarred' },
];
const COVERS = [['#7C3AED', '#DB2777'], ['#0E7C66', '#15803D'], ['#B91C1C', '#C2410C'], ['#1D4ED8', '#0891B2'], ['#8B1E3F', '#A6264C'], ['#CA8A04', '#65A30D']];
const coverOf = (s: string) => COVERS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COVERS.length];
const BARS = 60;

/** Status › ♪ — pick a song: 🔍, Files (Android's own file picker) / Recent / Starred, ▶ to listen, ☆ to star, → to
 *  use it; then choose the part that plays (15 or 30 s) and Done. */
export function MusicPicker({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (m: StatusMusicPick) => void }) {
  const insets = useSafeAreaInsets();
  const { toast } = useApp();
  const saved = useSavedSongs();
  const [tab, setTab] = useState<Tab>('recent');
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Song | null>(null);
  const player = useAudioPlayer(null, { updateInterval: 120 });
  const status = useAudioPlayerStatus(player);
  const [playing, setPlaying] = useState<string | null>(null);

  // closing stops any preview
  useEffect(() => {
    if (!visible) player.pause();
  }, [visible, player]);

  const fromFiles = async () => {
    const r = await withSystemUi(() => DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: false })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (!a) return;
    const mimeType = songMime(a.name, a.mimeType);
    if (!mimeType) return toast(t('status.fileTypes'));
    if (a.size && a.size > MAX_SONG_BYTES) return toast(t('status.songTooBig'));
    setChosen({ uri: a.uri, mimeType, ...songFromFileName(a.name) });
  };

  const preview = (s: Song) => {
    if (playing === s.uri && status.playing) {
      player.pause();
      return;
    }
    void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    if (playing !== s.uri) {
      player.replace(s.uri);
      setPlaying(s.uri);
    }
    player.play();
  };

  const base: Song[] = tab === 'recent' ? saved.recent : saved.starred;
  const needle = q.trim().toLowerCase();
  const list = needle ? base.filter((s) => `${s.title} ${s.artist ?? ''}`.toLowerCase().includes(needle)) : base;
  const featured = (saved.starred.length ? saved.starred : saved.recent).slice(0, 5);
  const starredSet = new Set(saved.starred.map((s) => s.uri));

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => (chosen ? setChosen(null) : onClose())} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 8 }}>
        {chosen ? (
          <PartPicker
            song={chosen}
            onBack={() => setChosen(null)}
            onDone={(m) => {
              player.pause();
              void rememberSong(chosen);
              setChosen(null);
              onPick(m);
            }}
          />
        ) : (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
              <Pressable onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('status.closeMusic')}><X size={24} color={colors.text} /></Pressable>
              <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, height: 50, borderRadius: 25, backgroundColor: colors.raised, paddingHorizontal: 16 }}>
                <Search size={20} color={colors.textSecondary} />
                <TextInput value={q} onChangeText={setQ} placeholder={t('status.searchMusic')} placeholderTextColor={colors.textTertiary} selectionColor={colors.accentText}
                  style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16 }} accessibilityLabel={t('status.searchMusic')} />
                {q ? <Pressable onPress={() => setQ('')} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('status.clearSearch')}><X size={18} color={colors.textSecondary} /></Pressable> : null}
              </View>
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 10, paddingHorizontal: 14, paddingVertical: 14 }} accessibilityRole="tablist">
              {TABS.map((x) => {
                const on = tab === x.key;
                return (
                  <Pressable key={x.key} onPress={() => setTab(x.key)} accessibilityRole="tab" accessibilityState={{ selected: on }}
                    style={{ height: 40, paddingHorizontal: 18, borderRadius: 20, borderWidth: 1, borderColor: on ? colors.accentText : colors.borderStrong, backgroundColor: on ? colors.accentTint : 'transparent', justifyContent: 'center' }}>
                    <AppText style={{ fontFamily: on ? fonts.semibold : fonts.medium, fontSize: 15 }} color={on ? colors.accentText : colors.textSecondary}>{t(x.label)}</AppText>
                  </Pressable>
                );
              })}
              <Pressable onPress={() => void fromFiles()} accessibilityRole="button" accessibilityLabel={t('status.pickFromFiles')}
                style={{ height: 40, paddingHorizontal: 16, borderRadius: 20, borderWidth: 1, borderColor: colors.borderStrong, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <FolderOpen size={17} color={colors.textSecondary} />
                <AppText style={{ fontFamily: fonts.medium, fontSize: 15 }} color={colors.textSecondary}>{t('status.files')}</AppText>
              </Pressable>
            </ScrollView>

            <FlatList
              data={list}
              keyExtractor={(s) => s.uri}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: insets.bottom + 24, flexGrow: 1 }}
              ListHeaderComponent={featured.length && !needle && tab !== 'starred' ? (
                <View style={{ paddingBottom: 8 }}>
                  <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 14, gap: 12 }}>
                    {featured.map((s) => (
                      <View key={s.uri} style={{ width: 320, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, borderRadius: 18, backgroundColor: coverOf(s.title)[0] + '55', borderWidth: 1, borderColor: coverOf(s.title)[0] }}>
                        <Cover song={s} size={64} playing={playing === s.uri && status.playing} onPress={() => preview(s)} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <AppText numberOfLines={1} style={{ fontFamily: fonts.semibold, fontSize: 17 }}>{s.title}</AppText>
                          <AppText numberOfLines={1} color={colors.textSecondary}>{s.artist ?? t('status.unknownArtist')}</AppText>
                        </View>
                        <Pressable onPress={() => void toggleStar(s)} hitSlop={8} accessibilityRole="button" accessibilityLabel={starredSet.has(s.uri) ? t('common.unstar') : t('common.star')}>
                          <Star size={22} color={colors.text} fill={starredSet.has(s.uri) ? colors.text : 'transparent'} />
                        </Pressable>
                        <Pressable onPress={() => setChosen(s)} accessibilityRole="button" accessibilityLabel={t('status.useSong', { title: s.title })} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center' }}>
                          <ArrowRight size={21} color={colors.white} />
                        </Pressable>
                      </View>
                    ))}
                  </ScrollView>
                </View>
              ) : undefined}
              ListEmptyComponent={
                    <View style={{ alignItems: 'center', padding: 32, gap: 14 }}>
                      <Music size={40} color={colors.textTertiary} />
                      <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>
                        {needle ? t('status.noSongsMatch', { q: q.trim() })
                          : tab === 'recent' ? t('status.recentEmpty') : t('status.starredEmpty')}
                      </AppText>
                      <Pressable onPress={() => void fromFiles()} accessibilityRole="button" style={{ paddingHorizontal: 18, paddingVertical: 10 }}>
                        <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('status.chooseFromFiles')}</AppText>
                      </Pressable>
                    </View>
              }
              renderItem={({ item: s }) => (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14, paddingVertical: 9 }}>
                  <Cover song={s} size={58} playing={playing === s.uri && status.playing} onPress={() => preview(s)} />
                  <Pressable onPress={() => setChosen(s)} style={{ flex: 1, minWidth: 0 }} accessibilityRole="button" accessibilityLabel={`${s.title}${s.artist ? `, ${s.artist}` : ''}`}>
                    <AppText numberOfLines={1} style={{ fontFamily: fonts.medium, fontSize: 16.5 }}>{s.title}</AppText>
                    <AppText numberOfLines={1} color={colors.textSecondary} style={{ fontSize: 14 }}>{[s.artist, songTime(s.durationSec)].filter(Boolean).join(' · ') || t('status.song')}</AppText>
                  </Pressable>
                  <Pressable onPress={() => void toggleStar(s)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t(starredSet.has(s.uri) ? 'status.unstarSong' : 'status.starSong', { title: s.title })}>
                    <Star size={22} color={colors.text} fill={starredSet.has(s.uri) ? colors.text : 'transparent'} />
                  </Pressable>
                  <Pressable onPress={() => setChosen(s)} accessibilityRole="button" accessibilityLabel={t('status.useSong', { title: s.title })}
                    style={({ pressed }) => ({ width: 46, height: 46, borderRadius: 23, backgroundColor: pressed ? colors.border : colors.raised, alignItems: 'center', justifyContent: 'center' })}>
                    <ArrowRight size={21} color={colors.text} />
                  </Pressable>
                </View>
              )}
            />
          </>
        )}
      </View>
    </Modal>
  );
}

function Cover({ song, size, playing, onPress }: { song: Song; size: number; playing: boolean; onPress: () => void }) {
  const [a, b] = coverOf(song.title);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={t(playing ? 'status.pauseSong' : 'status.playSong', { title: song.title })}
      style={{ width: size, height: size, borderRadius: 10, backgroundColor: a, borderWidth: 3, borderColor: b, alignItems: 'center', justifyContent: 'center' }}>
      <Music size={size * 0.34} color="rgba(255,255,255,0.35)" style={{ position: 'absolute' }} />
      {playing ? <Pause size={size * 0.36} color="#fff" fill="#fff" /> : <Play size={size * 0.36} color="#fff" fill="#fff" />}
    </Pressable>
  );
}

/** Choose the part of the song that plays: drag the window along the waveform, 15 / 30 s, ▶ to hear it. */
function PartPicker({ song, onBack, onDone }: { song: Song; onBack: () => void; onDone: (m: StatusMusicPick) => void }) {
  const insets = useSafeAreaInsets();
  const player = useAudioPlayer(song.uri, { updateInterval: 100 });
  const status = useAudioPlayerStatus(player);
  const [clip, setClip] = useState<MusicClip>(15);
  const [rawStart, setStart] = useState(0);
  const [width, setWidth] = useState(1);
  const length = song.durationSec || status.duration || 0;
  /** the chosen start, kept inside the song for the current length / clip */
  const start = clampStart(rawStart, length, clip);
  const bars = useMemo(() => waveFor(song.uri, BARS), [song.uri]);
  const winFrac = length ? Math.min(1, clip / length) : 1;
  const startFrac = length ? start / length : 0;

  // stop at the end of the chosen part
  useEffect(() => {
    if (status.playing && status.currentTime >= start + clip) {
      player.pause();
      void player.seekTo(start);
    }
  }, [status.playing, status.currentTime, start, clip, player]);

  const latest = useLatest({ width, length, clip, start });
  const pan = useMemo(() => {
    const g = { s0: 0 };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => { g.s0 = latest().start; },
      onPanResponderMove: (_, d) => {
        const { width: w, length: len, clip: c } = latest();
        if (!len) return;
        setStart(clampStart(g.s0 + (d.dx / w) * len, len, c));
      },
      onPanResponderRelease: () => {
        void player.seekTo(latest().start);
      },
    });
  }, [latest, player]);

  const toggle = async () => {
    if (status.playing) return player.pause();
    await setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    await player.seekTo(start);
    player.play();
  };

  return (
    <View style={{ flex: 1, paddingHorizontal: 18 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Pressable onPress={onBack} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('status.backToSongs')}><ArrowLeft size={24} color={colors.text} /></Pressable>
        <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 18 }}>{t('status.chooseThePart')}</AppText>
        <Pressable onPress={() => { player.pause(); onDone({ ...song, startSec: start, durationSec: Math.min(clip, length || clip) }); }} accessibilityRole="button"
          style={({ pressed }) => ({ backgroundColor: pressed ? colors.accentTint : colors.accent, borderRadius: 20, paddingHorizontal: 20, paddingVertical: 9 })}>
          <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>{t('common.done')}</AppText>
        </Pressable>
      </View>

      <View style={{ alignItems: 'center', marginTop: 40, gap: 14 }}>
        <Cover song={song} size={140} playing={status.playing} onPress={() => void toggle()} />
        <AppText numberOfLines={1} style={{ fontFamily: fonts.semibold, fontSize: 20 }}>{song.title}</AppText>
        <AppText numberOfLines={1} color={colors.textSecondary}>{song.artist ?? t('status.unknownArtist')}</AppText>
      </View>

      <View style={{ marginTop: 36 }}>
        <AppText color={colors.textSecondary} style={{ textAlign: 'center', marginBottom: 12 }}>
          {length ? `${songTime(start)} – ${songTime(Math.min(length, start + clip))}` : t('status.loadingSong')}
        </AppText>
        <View onLayout={(e) => setWidth(Math.max(1, e.nativeEvent.layout.width))} style={{ height: 70, justifyContent: 'center' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 60 }}>
            {bars.map((v, i) => {
              const f = (i + 0.5) / BARS;
              const inside = f >= startFrac && f <= startFrac + winFrac;
              return <View key={i} style={{ width: 3, height: Math.max(6, v * 56), borderRadius: 2, backgroundColor: inside ? colors.accentText : colors.borderStrong }} />;
            })}
          </View>
          <View {...pan.panHandlers} accessibilityLabel={t('status.dragPart')}
            style={{ position: 'absolute', top: 0, bottom: 0, left: startFrac * width, width: Math.max(28, winFrac * width), borderRadius: 12, borderWidth: 3, borderColor: colors.white }} />
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 12, marginTop: 22 }}>
          {MUSIC_CLIPS.map((c) => (
            <Pressable key={c} onPress={() => setClip(c)} accessibilityRole="radio" accessibilityState={{ checked: clip === c }}
              style={{ height: 40, paddingHorizontal: 20, borderRadius: 20, justifyContent: 'center', backgroundColor: clip === c ? colors.accentTint : colors.raised, borderWidth: 1, borderColor: clip === c ? colors.accentText : 'transparent' }}>
              <AppText color={clip === c ? colors.accentText : colors.text} style={{ fontFamily: fonts.semibold }}>{t('status.clipSec', { count: c })}</AppText>
            </Pressable>
          ))}
        </View>
        <AppText variant="caption" color={colors.textTertiary} style={{ textAlign: 'center', marginTop: 18, paddingBottom: insets.bottom }}>
          {t('status.musicRights')}
        </AppText>
      </View>
    </View>
  );
}
