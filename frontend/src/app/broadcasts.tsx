import React from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Megaphone, Plus } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState, Fab } from '@/components/Controls';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { listNameOf } from '@/lib/broadcasts';
import { useBroadcasts } from '@/lib/broadcastStore';
import { nav } from '@/lib/nav';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

/** My broadcast lists (kept on this phone and in the chat backup). */
export default function Broadcasts() {
  const insets = useSafeAreaInsets();
  const data = useBroadcasts();
  return (
    <Screen>
      <Header title={t('msgExtras.broadcastLists')} />
      {!data.lists.length ? (
        <EmptyState icon={Megaphone} title={t('msgExtras.noLists')} sub={t('msgExtras.noListsSub')} />
      ) : (
        <FlatList
          data={data.lists}
          keyExtractor={(l) => l.id}
          contentContainerStyle={{ paddingBottom: insets.bottom + 90 }}
          renderItem={({ item }) => {
            const last = data.sends[item.id]?.at(-1);
            return (
              <Pressable onPress={() => nav.push({ pathname: '/broadcast/[id]', params: { id: item.id } })} accessibilityRole="button"
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
                <View style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accentTint }}>
                  <Megaphone size={22} color={colors.accentText} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{listNameOf(item, (x) => getPerson(x).name)}</AppText>
                  <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>
                    {last ? (last.text ?? last.caption ?? (last.kind === 'image' ? t('common.photo') : last.kind === 'video' ? t('common.video') : t('common.message'))) : t('msgExtras.people', { count: item.members.length })}
                  </AppText>
                </View>
              </Pressable>
            );
          }}
        />
      )}
      <Fab icon={Plus} label={t('msgExtras.newBroadcast')} onPress={() => nav.push('/new-broadcast')} style={{ position: 'absolute', right: 16, bottom: insets.bottom + 16 }} />
    </Screen>
  );
}
