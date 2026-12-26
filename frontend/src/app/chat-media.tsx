import React, { useMemo, useState } from 'react';
import { FlatList, Image, Linking, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { FileText, Image as ImageIcon, ImageOff, Link2, Play, Video as VideoIcon, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { DocumentCard, useLocalMedia } from '@/components/MediaBits';
import { BottomInset, Screen } from '@/components/Screen';
import { useChatMediaMessages } from '@/components/useChatMediaMessages';
import { getPerson } from '@/data/people';
import type { Message } from '@/data/types';
import { chatMediaOf } from '@/lib/chatMedia';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

const COLS = 3;
const GAP = 2;
type Tab = 'recent' | 'photos' | 'videos' | 'docs' | 'links';
const TABS: { key: Exclude<Tab, 'recent'>; label: 'msgScreens.tabPhotos' | 'msgScreens.tabVideos' | 'msgScreens.tabDocs' | 'msgScreens.tabLinks'; icon: LucideIcon }[] = [
  { key: 'photos', label: 'msgScreens.tabPhotos', icon: ImageIcon },
  { key: 'videos', label: 'msgScreens.tabVideos', icon: VideoIcon },
  { key: 'docs', label: 'msgScreens.tabDocs', icon: FileText },
  { key: 'links', label: 'msgScreens.tabLinks', icon: Link2 },
];

function Tile({ m, size }: { m: Message; size: number }) {
  const { uri } = useLocalMedia(m);
  const src = uri ?? m.media?.thumb;
  return (
    <Pressable
      onPress={() => nav.push({ pathname: '/media-viewer', params: { chatId: m.chatId, id: m.id, uri: uri ?? '', mime: m.media?.mimeType ?? 'image/jpeg' } })}
      accessibilityRole="imagebutton"
      accessibilityLabel={`${m.kind === 'video' ? t('common.video') : t('common.photo')}${m.caption ? `: ${m.caption}` : ''}`}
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
  const { toast } = useApp();
  const { width } = useWindowDimensions();
  const [tab, setTab] = useState<Tab>('recent');
  const messages = useChatMediaMessages(chatId);
  const all = useMemo(() => chatMediaOf(messages), [messages]);
  const size = Math.floor((width - GAP * (COLS - 1)) / COLS);
  const grid = tab === 'photos' ? all.photos : tab === 'videos' ? all.videos : all.visual;
  const count: Record<Exclude<Tab, 'recent'>, number> = { photos: all.photos.length, videos: all.videos.length, docs: all.docs.length, links: all.links.length };

  const openLink = (url: string) => {
    const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    if (!/^https?:\/\//i.test(href)) return toast(t('msgScreens.cantOpenLink'));
    void Linking.openURL(href).catch(() => toast(t('msgScreens.cantOpenLink')));
  };

  return (
    <Screen>
      <Header title={t('msgScreens.allMedia')} />
      <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 14, gap: 10 }}>
          {TABS.map((tb) => {
            const on = tab === tb.key;
            const Icon = tb.icon;
            return (
              <Pressable key={tb.key} onPress={() => setTab(on ? 'recent' : tb.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${t(tb.label)}, ${count[tb.key]}`}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, height: 46, borderRadius: 23, borderWidth: 1,
                  borderColor: on ? colors.accentText : colors.borderStrong, backgroundColor: on ? colors.accentTint : pressed ? colors.raised : 'transparent' })}>
                <Icon size={20} color={on ? colors.accentText : colors.text} />
                <AppText style={{ fontSize: 16, fontFamily: fonts.medium }} color={on ? colors.accentText : colors.text}>{t(tb.label)}</AppText>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {tab === 'docs' ? (
        <FlatList
          key="docs"
          ListFooterComponent={<BottomInset extra={16} />}
          data={all.docs}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
          renderItem={({ item }) => (
            <View style={{ backgroundColor: colors.surface, borderRadius: 14, padding: 6, borderWidth: 1, borderColor: colors.border }}>
              <DocumentCard m={item} />
              <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 6, paddingTop: 4 }}>{item.senderId === 'me' ? t('common.you') : getPerson(item.senderId).name}</AppText>
            </View>
          )}
          ListEmptyComponent={<EmptyState icon={FileText} title={t('msgScreens.noDocs')} sub={t('msgScreens.noDocsSub')} />}
        />
      ) : tab === 'links' ? (
        <FlatList
          key="links"
          ListFooterComponent={<BottomInset extra={16} />}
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
                <AppText variant="caption" color={colors.textTertiary} numberOfLines={1}>{item.m.senderId === 'me' ? t('common.you') : getPerson(item.m.senderId).name}</AppText>
              </View>
            </Pressable>
          )}
          ListEmptyComponent={<EmptyState icon={Link2} title={t('msgScreens.noLinks')} sub={t('msgScreens.noLinksSub')} />}
        />
      ) : (
        <FlatList
          key="grid"
          ListFooterComponent={<BottomInset extra={16} />}
          data={grid}
          numColumns={COLS}
          keyExtractor={(m) => m.id}
          columnWrapperStyle={{ gap: GAP }}
          contentContainerStyle={{ gap: GAP, flexGrow: 1 }}
          ListHeaderComponent={grid.length ? (
            <AppText style={{ paddingHorizontal: 16, paddingTop: 18, paddingBottom: 12, fontFamily: fonts.semibold, fontSize: 15, letterSpacing: 0.6 }} color={colors.textSecondary}>
              {t(tab === 'recent' ? 'msgScreens.recentHeader' : tab === 'photos' ? 'msgScreens.photosHeader' : 'msgScreens.videosHeader')}
            </AppText>
          ) : undefined}
          renderItem={({ item }) => <Tile m={item} size={size} />}
          ListEmptyComponent={<EmptyState icon={ImageOff} title={t(tab === 'videos' ? 'msgScreens.noVideos' : 'msgScreens.noPhotos')} sub={t('msgScreens.noMediaSub')} />}
        />
      )}
    </Screen>
  );
}
