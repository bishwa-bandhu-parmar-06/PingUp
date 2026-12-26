import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { EllipsisVertical, Info, Link2, Megaphone, Plus, Users } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { CommunityAvatar, CommunityRowView, PillButton, useCommunityRun } from '@/components/CommunityBits';
import { EmptyState, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { LoadError } from '@/components/LoadError';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { PopupMenu, type MenuItem } from '@/components/Sheets';
import { registerPeople } from '@/data/people';
import { joinState, splitGroups, type CommunityGroup } from '@/lib/communityCore';
import { communities, retryCommunity, useCommunity, useCommunityFailed } from '@/lib/communityStore';
import { nav } from '@/lib/nav';
import { safeId } from '@/lib/validation';
import { chatPreview, useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** A community: Announcements, the groups I'm in, and the others I can join or ask to join. */
export default function CommunityScreen() {
  const p = useLocalSearchParams<{ id?: string }>();
  const id = safeId(p.id ?? '') ?? '';
  const info = useCommunity(id);
  const loadFailed = useCommunityFailed(id);
  const { state } = useApp();
  const run = useCommunityRun();
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (info) registerPeople(info.groups.map((g) => ({ id: g.id, name: g.title, username: '', about: '', emoji: '👥', avatarUrl: g.avatarUrl })));
  }, [info]);

  if (info === undefined && loadFailed) return <Screen><Header title={t('communities.community')} /><LoadError onRetry={() => retryCommunity(id)} /></Screen>;
  if (info === undefined) return <Screen><Header title={t('communities.community')} /><ActivityIndicator style={{ marginTop: 40 }} color={colors.accentText} /></Screen>;
  if (!info) return <Screen><Header title={t('communities.community')} /><EmptyState icon={Users} title={t('communities.notFound')} sub={t('communities.notFoundSub')} /></Screen>;

  const admin = info.myRole === 'admin';
  const ann = state.chats.find((c) => c.id === info.announcementChatId);
  const { mine, others } = splitGroups(info.groups);
  const openChat = (chatId: string) => nav.push({ pathname: '/chat/[id]', params: { id: chatId } });
  const openInfo = () => nav.push({ pathname: '/community-info/[id]', params: { id } });

  const join = async (g: CommunityGroup) => {
    if (busy) return;
    setBusy(g.id);
    const r = await run(() => communities.joinGroup(id, g.id));
    setBusy(null);
    if (!r) return;
    if (r.pending) return;
    openChat(r.chatId);
  };

  const groupRow = (g: CommunityGroup) => {
    const s = joinState(g);
    const label = s === 'join' ? t('communities.join') : s === 'request' ? t('communities.request') : s === 'requested' ? t('communities.requested') : s === 'full' ? t('communities.full') : '';
    return (
      <CommunityRowView
        key={g.id}
        leading={<Avatar id={g.id} size={48} />}
        title={g.title}
        subtitle={t('communities.memberCount', { count: g.memberCount })}
        onPress={s === 'open' ? () => openChat(g.id) : undefined}
        right={s === 'open' ? null : (
          <PillButton label={busy === g.id ? t('communities.joining') : label} muted={s === 'requested' || s === 'full'} disabled={s === 'requested' || s === 'full' || !!busy} onPress={() => void join(g)} />
        )}
      />
    );
  };

  const items: MenuItem[] = [
    { label: t('communities.communityInfo'), icon: Info, onPress: openInfo },
    ...(info.canAddGroups ? [{ label: t('communities.addGroups'), icon: Plus, onPress: () => nav.push({ pathname: '/community-add-groups', params: { id } }) }] : []),
    ...(admin ? [{ label: t('communities.inviteMembers'), icon: Link2, onPress: openInfo }] : []),
  ];

  return (
    <Screen>
      <Header title={info.name} right={<IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenu(true)} />} />
      <ScrollView>
        <CommunityRowView
          leading={<CommunityAvatar id={info.id} name={info.name} avatarUrl={info.avatarUrl} size={56} />}
          title={info.name}
          subtitle={t('communities.summary', { count: info.memberCount, groups: info.groups.length })}
          onPress={openInfo}
        />
        <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 4 }} />
        <CommunityRowView
          leading={<View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: colors.accentTint, alignItems: 'center', justifyContent: 'center' }}><Megaphone size={22} color={colors.accentText} /></View>}
          title={t('communities.announcements')}
          subtitle={(ann && chatPreview(ann, state.messages[ann.id]).text) || (admin ? t('communities.announcementsAdminHint') : t('communities.announcementsHint'))}
          onPress={() => openChat(info.announcementChatId)}
          right={ann?.unread ? (
            <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
              <AppText style={{ fontSize: 12, fontFamily: fonts.semibold }} color={colors.white}>{String(ann.unread)}</AppText>
            </View>
          ) : null}
        />
        {mine.length ? <SectionLabel>{t('communities.groupsYoureIn')}</SectionLabel> : null}
        {mine.map(groupRow)}
        {others.length ? <SectionLabel>{t('communities.otherGroups')}</SectionLabel> : null}
        {others.map(groupRow)}
        {!info.groups.length ? (
          <AppText color={colors.textSecondary} style={{ textAlign: 'center', padding: 24 }}>{info.canAddGroups ? t('communities.noGroupsAdmin') : t('communities.noGroups')}</AppText>
        ) : null}
        {info.canAddGroups ? (
          <CommunityRowView
            leading={<View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}><Plus size={22} color={colors.text} /></View>}
            title={t('communities.addGroups')}
            onPress={() => nav.push({ pathname: '/community-add-groups', params: { id } })}
          />
        ) : null}
        <BottomInset extra={24} />
      </ScrollView>
      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={items} />
    </Screen>
  );
}
