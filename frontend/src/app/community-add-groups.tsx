import React, { useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Plus, Users } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { CommunityRowView, useCommunityRun } from '@/components/CommunityBits';
import { Button, Checkbox, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { groupsLeft, linkableGroups } from '@/lib/communityCore';
import { communities, useCommunity } from '@/lib/communityStore';
import { nav } from '@/lib/nav';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

/** Add groups: create a new group inside, or link groups I'm an admin of. */
export default function CommunityAddGroups() {
  const id = safeId(useLocalSearchParams<{ id?: string }>().id ?? '') ?? '';
  const info = useCommunity(id);
  const { state, toast } = useApp();
  const run = useCommunityRun();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const mine = useMemo(() => linkableGroups(state.chats), [state.chats]);
  const room = info ? groupsLeft(info) : 0;

  const toggle = (chatId: string) => setPicked((p) => {
    if (p.includes(chatId)) return p.filter((x) => x !== chatId);
    // still loading: no limit known yet, so no limit toast
    if (!info) return p;
    if (p.length >= room) { toast(t('communities.groupLimit', { max: 50 })); return p; }
    return [...p, chatId];
  });

  const add = async () => {
    if (busy || !picked.length) return;
    setBusy(true);
    const ok = await run(() => communities.link(id, picked), t('communities.groupsAdded', { count: picked.length }));
    setBusy(false);
    if (ok !== null) nav.back();
  };

  return (
    <Screen>
      <Header title={t('communities.addGroups')} subtitle={info ? info.name : undefined} />
      <FlatList
        data={mine}
        keyExtractor={(c) => c.id}
        ListHeaderComponent={(
          <>
            <CommunityRowView
              leading={<View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}><Plus size={22} color={colors.white} /></View>}
              title={t('communities.createNewGroup')}
              onPress={!info ? undefined : room > 0 ? () => nav.push({ pathname: '/community-new-group', params: { id } }) : () => toast(t('communities.groupLimit', { max: 50 }))}
            />
            <SectionLabel>{t('communities.addExisting')}</SectionLabel>
            {!mine.length ? <AppText color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingVertical: 12 }}>{t('communities.noLinkable')}</AppText> : null}
          </>
        )}
        renderItem={({ item }) => (
          <CommunityRowView
            leading={<Avatar id={item.avatarId} size={48} />}
            title={item.title}
            subtitle={t('communities.memberCount', { count: item.memberIds.length })}
            onPress={() => toggle(item.id)}
            right={<Checkbox value={picked.includes(item.id)} onChange={() => toggle(item.id)} round label={item.title} />}
          />
        )}
      />
      {mine.length ? (
        <View style={{ padding: 16 }}>
          <Button title={busy ? t('communities.adding') : t('communities.addCount', { count: picked.length })} icon={Users} onPress={() => void add()} disabled={busy || !picked.length} />
        </View>
      ) : null}
      <BottomInset />
    </Screen>
  );
}
