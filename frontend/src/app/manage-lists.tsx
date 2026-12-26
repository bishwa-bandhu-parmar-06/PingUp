import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { ChevronRight, Equal, Plus } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { chatListStore, useListPrefs } from '@/lib/chatListStore';
import { filterOrder, isPreset, listIdOf, MAX_LISTS, PRESETS } from '@/lib/chatLists';
import { useChatLock } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { filterChats } from '@/store/reducer';
import { colors, fonts, rgba } from '@/theme';
import { t } from '@/i18n';

/** Settings › Lists: create, open, reorder and restore the filters shown on the Chats tab. */
export default function ManageLists() {
  const prefs = useListPrefs();
  const { state, toast } = useApp();
  const order = filterOrder(prefs);
  const { locked } = useChatLock();
  // the same chats each preset shows on the Chats tab (locked chats stay hidden)
  const countOf = (k: 'unread' | 'favorites' | 'groups') => {
    const visible = state.chats.filter((c) => !locked.has(c.id));
    return k === 'favorites' ? visible.filter((c) => c.favorite).length : filterChats(visible, { filter: k }).length;
  };
  const chats = (n: number) => t('contacts.chatsCount', { count: n });
  const create = () => (chatListStore.full ? toast(t('contacts.listMax', { max: MAX_LISTS })) : nav.push('/new-list'));

  const row = (k: string) => {
    const id = listIdOf(k);
    const list = id ? prefs.lists.find((l) => l.id === id) : undefined;
    const label = list ? list.name : PRESETS.find((p) => p.key === k)?.label ?? k;
    const sub = list ? chats(state.chats.filter((c) => list.chatIds.includes(c.id) && !locked.has(c.id)).length) : isPreset(k) ? t('contacts.presetChats', { count: countOf(k) }) : '';
    if (!list && !isPreset(k)) return null;
    return (
      <Pressable key={k} onPress={() => nav.push({ pathname: '/list/[id]', params: { id: list ? list.id : k } })} accessibilityRole="button" accessibilityLabel={`${label}, ${sub}`}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }} numberOfLines={1}>{label}</AppText>
          <AppText variant="caption" color={colors.textSecondary}>{sub}</AppText>
        </View>
        <ChevronRight size={20} color={colors.textTertiary} />
      </Pressable>
    );
  };

  return (
    <Screen>
      <Header
        title={t('contacts.lists')}
        right={
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={Plus} label={t('contacts.newList')} onPress={create} />
            <IconButton icon={Equal} label={t('contacts.reorderLists')} onPress={() => nav.push('/reorder-lists')} />
          </View>
        }
      />
      <ScrollView>
        <Pressable onPress={create} accessibilityRole="button"
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}>
          <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
            <Plus size={22} color={colors.white} />
          </View>
          <View style={{ flex: 1 }}>
            <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>{t('contacts.createCustom')}</AppText>
            <AppText variant="caption" color={colors.textSecondary}>{t('contacts.createCustomSub')}</AppText>
          </View>
        </Pressable>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 4, fontSize: 14 }}>{t('contacts.yourLists')}</AppText>
        {order.map(row)}
        {prefs.hidden.length ? (
          <>
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 24, paddingBottom: 4, fontSize: 14 }}>{t('contacts.availablePresets')}</AppText>
            {prefs.hidden.filter(isPreset).map((k) => (
              <View key={k} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12 }}>
                <View style={{ flex: 1 }}>
                  <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>{PRESETS.find((p) => p.key === k)?.label}</AppText>
                  <AppText variant="caption" color={colors.textSecondary}>{t('contacts.presetChats', { count: countOf(k) })}</AppText>
                </View>
                <Pressable onPress={() => { chatListStore.restorePreset(k); toast(t('contacts.presetAdded', { name: PRESETS.find((p) => p.key === k)?.label ?? '' })); }} accessibilityRole="button" accessibilityLabel={t('contacts.addThing', { name: PRESETS.find((p) => p.key === k)?.label ?? '' })}
                  style={({ pressed }) => ({ paddingHorizontal: 24, paddingVertical: 9, borderRadius: 20, backgroundColor: pressed ? colors.accentHover : colors.accentTint })}>
                  <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('common.add')}</AppText>
                </Pressable>
              </View>
            ))}
          </>
        ) : null}
        <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 20, paddingTop: 20, lineHeight: 18 }}>
          {t('contacts.listsLocalNote')}
        </AppText>
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
