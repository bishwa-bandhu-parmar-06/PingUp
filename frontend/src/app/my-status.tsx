import React, { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Eye, Heart, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Chip } from '@/components/Controls';
import { IconButton } from '@/components/IconButton';
import { EnterView, PopOnChange } from '@/components/Motion';
import { StoryProgress } from '@/components/StoryProgress';
import { getPerson } from '@/data/people';
import { myStatus } from '@/data/statuses';
import { nav } from '@/lib/nav';
import { nowMs } from '@/lib/time';
import { statusTime } from '@/services/api/mappers';
import { StatusMusicLoop, StatusVideo, StatusVoice } from '@/components/status/StatusPlayback';
import { useApp } from '@/store/AppStore';
import { colors, fonts, radii } from '@/theme';

/** 15 · My status + who viewed it and who reacted with which emoji. */
export default function MyStatus() {
  const insets = useSafeAreaInsets();
  const { state, toast, seenStatusReactions, openChatWith, loadViewers, deleteStatus } = useApp();
  const [seg, setSeg] = useState(0);
  const liveItems = state.live ? state.myStatuses : null;
  const item = liveItems?.[Math.min(seg, liveItems.length - 1)];
  const segments = liveItems ? liveItems.length : myStatus.segments;
  // live: who viewed / reacted to the update on screen
  useEffect(() => { if (item) loadViewers(item.id); }, [item?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (liveItems && !liveItems.length) router.back(); }, [liveItems]);
  const [sheetOpen, setSheetOpen] = useState(true);
  const [onlyReactions, setOnlyReactions] = useState(false);
  // remember how many were "new" when we opened, to highlight them, then clear the badge
  const [newCount] = useState(state.unseenReactions);
  useEffect(() => { seenStatusReactions(); }, [seenStatusReactions]);

  const reactions = state.myViewers.filter((v) => v.reaction);
  const list = onlyReactions ? reactions : state.myViewers;
  const summary = Object.entries(reactions.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v.reaction!]: (acc[v.reaction!] ?? 0) + 1 }), {}))
    .sort((a, b) => b[1] - a[1]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LinearGradient colors={['#A6264C', '#5C162B', '#1F0A12']} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
      <Pressable style={StyleSheet.absoluteFill} onPress={() => setSheetOpen((o) => !o)} accessibilityLabel={sheetOpen ? 'Hide viewers' : 'Show viewers'} />
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 10 }}>
        <StoryProgress key={item?.id} count={Math.max(1, segments)} index={seg} duration={item && (item.kind === 'video' || item.kind === 'voice') ? Math.max(3000, Math.round((item.durationSec ?? 15) * 1000) + 400) : item?.music ? Math.round(item.music.durationSec * 1000) : undefined} paused={sheetOpen} onDone={() => (seg < segments - 1 ? setSeg(seg + 1) : router.back())} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }}>
          <IconButton icon={ArrowLeft} label="Back" color="#fff" box={36} onPress={() => router.back()} />
          <Avatar id="me" size={38} />
          <View style={{ flex: 1 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }} color="#fff">My status</AppText>
            <AppText variant="caption" color="rgba(255,255,255,0.7)">{item ? statusTime(item.at, nowMs()) : myStatus.time}</AppText>
          </View>
        </View>
      </View>
      {item?.music ? <StatusMusicLoop key={item.id} music={item.music} paused={sheetOpen} /> : null}
      {item?.kind === 'video' && item.mediaUrl ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { top: 90 }]}><StatusVideo uri={item.mediaUrl} paused={sheetOpen} label="My video status" overlayUrl={item.overlayUrl} /></View>
      ) : item?.kind === 'voice' && item.mediaUrl ? (
        <View style={[StyleSheet.absoluteFill, { top: 90 }]}><StatusVoice uri={item.mediaUrl} personId="me" durationSec={item.durationSec ?? 10} background={item.background} paused={sheetOpen} seed={item.id} /></View>
      ) : item?.mediaUrl ? <Image source={{ uri: item.mediaUrl }} style={[StyleSheet.absoluteFill, { top: 90 }]} resizeMode="contain" accessibilityLabel="My photo status" /> : null}
      {item?.kind === 'text' && item.background ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: item.background, opacity: 0.85 }]} /> : null}
      <View pointerEvents="none" style={{ flex: 1, justifyContent: item?.mediaUrl ? 'flex-end' : 'center', paddingHorizontal: 36, paddingBottom: sheetOpen ? 300 : 24 }}>
        <AppText variant="h1" color="#fff" style={{ textAlign: 'center', fontSize: item?.mediaUrl ? 18 : 30, lineHeight: item?.mediaUrl ? 24 : 38 }}>{item ? (item.text ?? item.caption ?? '') : myStatus.text}</AppText>
        {!item ? <AppText color="rgba(255,255,255,0.7)" style={{ textAlign: 'center', marginTop: 10, fontSize: 16 }}>{myStatus.sub}</AppText> : null}
      </View>

      {sheetOpen ? (
        <EnterView from={60} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '62%', backgroundColor: colors.surface, borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet, borderTopWidth: 1, borderColor: colors.border, paddingBottom: insets.bottom + 8 }}>
          <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong, alignSelf: 'center', marginTop: 10 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Eye size={18} color={colors.accentText} />
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{item ? item.viewCount : state.myViewCount}</AppText>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Heart size={17} color={colors.danger} fill={colors.danger} />
                <PopOnChange trigger={reactions.length}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{reactions.length}</AppText>
                </PopOnChange>
              </View>
              <View style={{ flexDirection: 'row' }}>
                {summary.slice(0, 4).map(([e, n]) => (
                  <AppText key={e} style={{ fontSize: 14 }}>{e}{n > 1 ? <AppText variant="caption" color={colors.textSecondary}>{n} </AppText> : ' '}</AppText>
                ))}
              </View>
            </View>
            <IconButton icon={Trash2} label="Delete status" size={18} color={colors.textSecondary} onPress={() => {
              if (item) {
                deleteStatus(item.id);
                setSeg(0);
              }
              toast('Status deleted');
              if (!item || segments <= 1) router.back();
            }} />
          </View>
          <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4 }}>
            <Chip label={`Viewed by ${item ? item.viewCount : state.myViewCount}`} active={!onlyReactions} onPress={() => setOnlyReactions(false)} />
            <Chip label={`Reactions · ${reactions.length}`} active={onlyReactions} onPress={() => setOnlyReactions(true)} />
          </View>
          <ScrollView>
            {list.map((v, i) => {
              const fresh = i < newCount && !!v.reaction;
              return (
                <Pressable
                  key={v.personId}
                  onPress={() => void openChatWith(v.personId).then((id) => { if (id) nav.push({ pathname: '/chat/[id]', params: { id } }); })}
                  accessibilityRole="button"
                  accessibilityLabel={`${getPerson(v.personId).name}, ${v.time}${v.reaction ? `, reacted ${v.reaction}` : ''}`}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 8, backgroundColor: pressed ? 'rgba(255,255,255,0.04)' : fresh ? 'rgba(224,87,127,0.08)' : 'transparent' })}
                >
                  <Avatar id={v.personId} size={42} bg={colors.surface} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AppText style={{ fontFamily: fonts.medium, fontSize: 15 }} numberOfLines={1}>{getPerson(v.personId).name}</AppText>
                    <AppText variant="caption" color={fresh ? colors.accentText : colors.textSecondary}>{fresh ? `New · reacted ${v.time.toLowerCase()}` : v.reaction ? `Reacted · ${v.time}` : `Viewed · ${v.time}`}</AppText>
                  </View>
                  {v.reaction ? (
                    <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: colors.raised, borderWidth: 1, borderColor: fresh ? colors.accentText : colors.border, alignItems: 'center', justifyContent: 'center' }}>
                      <AppText style={{ fontSize: 20, lineHeight: 26 }}>{v.reaction}</AppText>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
            {!list.length ? <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', padding: 24 }}>{onlyReactions ? 'No reactions yet' : 'No views yet'}</AppText> : null}
          </ScrollView>
        </EnterView>
      ) : null}
    </View>
  );
}
