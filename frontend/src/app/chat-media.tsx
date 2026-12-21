import React, { useMemo, useState } from 'react';
import { FlatList, Image, Linking, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { FileText, Image as ImageIcon, ImageOff, Link2, Play, Video as VideoIcon, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { DocumentCard, useLocalMedia } from '@/components/MediaBits';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import type { Message } from '@/data/types';
import { chatMediaOf } from '@/lib/chatMedia';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const COLS = 3;
const GAP = 2;
type Tab = 'recent' | 'photos' | 'videos' | 'docs' | 'links';
const TABS: { key: Exclude<Tab, 'recent'>; label: string; icon: LucideIcon }[] = [
  { key: 'photos', label: 'Photos', icon: ImageIcon },
  { key: 'videos', label: 'Videos', icon: VideoIcon },
  { key: 'docs', label: 'Docs', icon: FileText },
  { key: 'links', label: 'Links', icon: Link2 },
];

function Tile({ m, size }: { m: Message; size: number }) {
  const { uri } = useLocalMedia(m);
  const src = uri ?? m.media?.thumb;
  return (
    <Pressable
      onPress={() => nav.push({ pathname: '/media-viewer', params: { chatId: m.chatId, id: m.id, uri: uri ?? '', mime: m.media?.mimeType ?? 'image/jpeg' } })}
      accessibilityRole="imagebutton"
      accessibilityLabel={`${m.kind === 'video' ? 'Video' : 'Photo'}${m.caption ? `: ${m.caption}` : ''}`}
      style={{ width: size, height: size, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}
    >
      {src ? <Image source={{ uri: src }} style={{ width: size, height: size }} resizeMode="cover" /> : <ImageOff size={20} color={colors.textTertiary} />}
      {m.kind === 'video' ? (
        <View style={{ position: 'absolute', left: 6, bottom: 6, flexDirection: 'row', alignItems: 'center', gap: 3 }}>
          <Play size={12} color={colors.white} fill={colors.white} />
          {m.media?.durationSec ? <AppText style={{ fontSize: 11 }} color={colors.white}>{`${Math.floor(m.media.durationSec / 60)}:${String(Math.round(m.media.durationSec % 60)).padStart(2, '0')}`}</AppText> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

const hostOf = (url: string) => {
  const m = /^(?:https?:\/\/)?([^/?#]+)/i.exec(url);
  return (m?.[1] ?? url).replace(/^www\./, '');
};

/** All media (Contact info › Media, links and docs): recent photos & videos, or Photos / Videos / Docs / Links. */
export default function ChatMedia() {
  const { chatId } = useLocalSearchParams<{ chatId: string }>();
  const { state, toast } = useApp();
  const { width } = useWindowDimensions();
  const [tab, setTab] = useState<Tab>('recent');
  const all = useMemo(() => chatMediaOf(state.messages[chatId ?? ''] ?? []), [state.messages, chatId]);
  const size = Math.floor((width - GAP * (COLS - 1)) / COLS);
  const grid = tab === 'photos' ? all.photos : tab === 'videos' ? all.videos : all.visual;
  const count: Record<Exclude<Tab, 'recent'>, number> = { photos: all.photos.length, videos: all.videos.length, docs: all.docs.length, links: all.links.length };

  const openLink = (url: string) => {
    const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    if (!/^https?:\/\//i.test(href)) return toast('Can’t open this link');
    void Linking.openURL(href).catch(() => toast('Can’t open this link'));
  };

  return (
    <Screen>
      <Header title="All media" />
      <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}>
          {TABS.map((t) => {
            const on = tab === t.key;
            const Icon = t.icon;
            return (
              <Pressable key={t.key} onPress={() => setTab(on ? 'recent' : t.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${t.label}, ${count[t.key]}`}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, height: 46, borderRadius: 23, borderWidth: 1,
                  borderColor: on ? colors.accentText : colors.borderStrong, backgroundColor: on ? colors.accentTint : pressed ? colors.raised : 'transparent' })}>
                <Icon size={20} color={on ? colors.accentText : colors.text} />
                <AppText style={{ fontSize: 16, fontFamily: fonts.medium }} color={on ? colors.accentText : colors.text}>{t.label}</AppText>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {tab === 'docs' ? (
        <FlatList
          key="docs"
          data={all.docs}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
          renderItem={({ item }) => (
            <View style={{ backgroundColor: colors.surface, borderRadius: 14, padding: 6, borderWidth: 1, borderColor: colors.border }}>
              <DocumentCard m={item} />
              <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 6, paddingTop: 4 }}>{item.senderId === 'me' ? 'You' : getPerson(item.senderId).name}</AppText>
            </View>
          )}
          ListEmptyComponent={<EmptyState icon={FileText} title="No documents" sub="Files shared in this chat show up here." />}
        />
      ) : tab === 'links' ? (
        <FlatList
          key="links"
          data={all.links}
          keyExtractor={(l) => `${l.m.id}:${l.url}`}
          contentContainerStyle={{ paddingVertical: 8, flexGrow: 1 }}
          renderItem={({ item }) => (
            <Pressable onPress={() => openLink(item.url)} accessibilityRole="link"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}>
              <View style={{ width: 48, height: 48, borderRadius: 12, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
                <Link2 size={22} color={colors.accentText} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText style={{ fontFamily: fonts.medium, fontSize: 15.5 }} numberOfLines={1}>{hostOf(item.url)}</AppText>
                <AppText variant="caption" color={colors.accentText} numberOfLines={1}>{item.url}</AppText>
                <AppText variant="caption" color={colors.textTertiary} numberOfLines={1}>{item.m.senderId === 'me' ? 'You' : getPerson(item.m.senderId).name}</AppText>
              </View>
            </Pressable>
          )}
          ListEmptyComponent={<EmptyState icon={Link2} title="No links" sub="Links shared in this chat show up here." />}
        />
      ) : (
        <FlatList
          key="grid"
          data={grid}
          numColumns={COLS}
          keyExtractor={(m) => m.id}
          columnWrapperStyle={{ gap: GAP }}
          contentContainerStyle={{ gap: GAP, flexGrow: 1 }}
          ListHeaderComponent={grid.length ? (
            <AppText style={{ paddingHorizontal: 16, paddingTop: 18, paddingBottom: 12, fontFamily: fonts.semibold, fontSize: 15, letterSpacing: 0.6 }} color={colors.textSecondary}>
              {tab === 'recent' ? 'RECENT' : tab === 'photos' ? 'PHOTOS' : 'VIDEOS'}
            </AppText>
          ) : undefined}
          renderItem={({ item }) => <Tile m={item} size={size} />}
          ListEmptyComponent={<EmptyState icon={ImageOff} title={tab === 'videos' ? 'No videos' : 'No photos'} sub="Photos and videos shared in this chat show up here." />}
        />
      )}
    </Screen>
  );
}
