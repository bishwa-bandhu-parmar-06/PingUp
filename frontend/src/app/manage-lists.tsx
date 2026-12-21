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
import { colors, fonts } from '@/theme';

/**
 * Lists (Settings › Lists, or long-press All): ＋ creates a list; "Your lists" is every filter on the
 * Chats tab in order — Unread, Favorites, Groups and the lists you made — and each opens its own page;
 * "Available presets" are the built-in lists you took off, each with Add. ≡ reorders.
 */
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
  const chats = (n: number) => `${n} chat${n === 1 ? '' : 's'}`;
  const create = () => (chatListStore.full ? toast(`You can have up to ${MAX_LISTS} lists`) : nav.push('/new-list'));

  const row = (k: string) => {
    const id = listIdOf(k);
    const list = id ? prefs.lists.find((l) => l.id === id) : undefined;
    const label = list ? list.name : PRESETS.find((p) => p.key === k)?.label ?? k;
    const sub = list ? chats(list.chatIds.length) : isPreset(k) ? `Preset · ${chats(countOf(k))}` : '';
    if (!list && !isPreset(k)) return null;
    return (
      <Pressable key={k} onPress={() => nav.push({ pathname: '/list/[id]', params: { id: list ? list.id : k } })} accessibilityRole="button" accessibilityLabel={`${label}, ${sub}`}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? 'rgba(255,255,255,0.03)' : 'transparent' })}>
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
        title="Lists"
        right={
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={Plus} label="New list" onPress={create} />
            <IconButton icon={Equal} label="Reorder lists" onPress={() => nav.push('/reorder-lists')} />
          </View>
        }
      />
      <ScrollView>
        <Pressable onPress={create} accessibilityRole="button"
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? 'rgba(255,255,255,0.03)' : 'transparent' })}>
          <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
            <Plus size={22} color={colors.white} />
          </View>
          <View style={{ flex: 1 }}>
            <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>Create a custom list</AppText>
            <AppText variant="caption" color={colors.textSecondary}>Like Work or Family — it becomes a filter on your Chats tab</AppText>
          </View>
        </Pressable>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 4, fontSize: 14 }}>Your lists</AppText>
        {order.map(row)}
        {prefs.hidden.length ? (
          <>
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 24, paddingBottom: 4, fontSize: 14 }}>Available presets</AppText>
            {prefs.hidden.filter(isPreset).map((k) => (
              <View key={k} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12 }}>
                <View style={{ flex: 1 }}>
                  <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>{PRESETS.find((p) => p.key === k)?.label}</AppText>
                  <AppText variant="caption" color={colors.textSecondary}>Preset · {chats(countOf(k))}</AppText>
                </View>
                <Pressable onPress={() => { chatListStore.restorePreset(k); toast(`${PRESETS.find((p) => p.key === k)?.label} added to your Chats filters`); }} accessibilityRole="button" accessibilityLabel={`Add ${PRESETS.find((p) => p.key === k)?.label}`}
                  style={({ pressed }) => ({ paddingHorizontal: 24, paddingVertical: 9, borderRadius: 20, backgroundColor: pressed ? colors.accentHover : colors.accentTint })}>
                  <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>Add</AppText>
                </Pressable>
              </View>
            ))}
          </>
        ) : null}
        <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 20, paddingTop: 20, lineHeight: 18 }}>
          Lists are kept on this phone only. Long-press a filter on the Chats tab for its options.
        </AppText>
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
