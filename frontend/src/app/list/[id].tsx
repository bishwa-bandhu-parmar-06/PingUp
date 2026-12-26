import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Pencil, Plus, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import type { Chat } from '@/data/types';
import { chatListStore, useListPrefs } from '@/lib/chatListStore';
import { listMuteState, orderFavorites, PRESETS, REMOVABLE, type PresetKey } from '@/lib/chatLists';
import { useChatLock } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { filterChats, sortChats } from '@/store/reducer';
import { colors, fonts, rgba } from '@/theme';
import { t } from '@/i18n';

const PREVIEW = 3;

/** A list's page (Lists › tap a list, or long-press its pill › Manage): the chats it includes, See all, and Mute
 *  notifications for every chat in it. Top right: 🗑 deletes, ✏ edits. */
export default function ListPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const prefs = useListPrefs();
  const { state, muteChats, toast } = useApp();
  const [all, setAll] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { locked } = useChatLock();
  const preset = PRESETS.find((p) => p.key === id)?.key as PresetKey | undefined;
  const favorites = preset === 'favorites';
  const auto = preset === 'unread' || preset === 'groups'; // filled in by Vaanio, not by hand
  const list = preset ? undefined : prefs.lists.find((l) => l.id === id);
  const onTab = !preset || !prefs.hidden.includes(preset);
  const deletable = !!list || (!!preset && (REMOVABLE as string[]).includes(preset) && onTab);

  if (!preset && !list) {
    return (
      <Screen>
        <Header title={t('contacts.listTitle')} />
        <AppText color={colors.textSecondary} style={{ textAlign: 'center', padding: 32 }}>{t('contacts.listDeleted')}</AppText>
      </Screen>
    );
  }

  const visible = state.chats.filter((c) => !locked.has(c.id));
  const included: Chat[] = favorites
    ? orderFavorites(sortChats(visible.filter((c) => c.favorite)), prefs.favOrder) // in the order set in Edit (archived ones too)
    : preset
      ? filterChats(visible, { filter: preset }) // as on the Chats tab
      : list!.chatIds.map((cid) => visible.find((c) => c.id === cid)).filter((c): c is Chat => !!c);
  const shown = all ? included : included.slice(0, PREVIEW);
  // Mute covers every chat in the list — locked ones too, though they stay hidden here
  const members: Chat[] = favorites
    ? state.chats.filter((c) => c.favorite)
    : preset
      ? filterChats(state.chats, { filter: preset })
      : list!.chatIds.map((cid) => state.chats.find((c) => c.id === cid)).filter((c): c is Chat => !!c);
  const mute = listMuteState(members);
  const title = preset ? PRESETS.find((p) => p.key === preset)!.label : list!.name;
  const edit = (step?: 'chats') => nav.push({ pathname: '/new-list', params: { id: favorites ? 'favorites' : list!.id, ...(step ? { step } : {}) } });

  return (
    <Screen>
      <Header
        title={title}
        right={
          <View style={{ flexDirection: 'row' }}>
            {deletable ? <IconButton icon={Trash2} label={t('contacts.deleteList')} onPress={() => setConfirm(true)} /> : null}
            {auto ? null : <IconButton icon={Pencil} label={t('contacts.editList')} onPress={() => edit()} />}
          </View>
        }
      />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 6, fontSize: 14 }}>{t('contacts.included')}</AppText>
        {auto ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingBottom: 8, lineHeight: 18 }}>
            {preset === 'unread' ? t('contacts.unreadAuto') : t('contacts.groupsAuto')}
            {onTab ? '' : ` ${t('misc.listNotOnTab')}`}
          </AppText>
        ) : (
          <Pressable onPress={() => edit('chats')} accessibilityRole="button"
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}>
            <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Plus size={24} color={colors.white} />
            </View>
            <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>{t('contacts.addPeopleGroups')}</AppText>
          </Pressable>
        )}
        {auto && !included.length ? (
          <AppText color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingVertical: 16 }}>{preset === 'unread' ? t('contacts.caughtUp') : t('contacts.noGroups')}</AppText>
        ) : null}
        {shown.map((c) => (
          <Pressable key={c.id} onPress={() => nav.push({ pathname: '/chat/[id]', params: { id: c.id } })} accessibilityRole="button"
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}>
            <Avatar id={c.avatarId} size={48} />
            <AppText style={{ flex: 1, fontFamily: fonts.medium, fontSize: 16 }} numberOfLines={1}>{c.isSelf ? t('contacts.nameYou', { name: state.profile.name }) : c.title}</AppText>
          </Pressable>
        ))}
        {included.length > PREVIEW ? (
          <Pressable onPress={() => setAll((a) => !a)} accessibilityRole="button"
            style={{ alignSelf: 'flex-start', marginLeft: 20, marginTop: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 8 }}>
            <AppText style={{ fontFamily: fonts.medium }} color={colors.accentText}>{all ? t('contacts.showLess') : t('contacts.seeAll', { count: included.length })}</AppText>
          </Pressable>
        ) : null}

        <View style={{ height: 1, backgroundColor: colors.border, marginTop: 20 }} />
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 6, fontSize: 14 }}>{t('groups.notifications')}</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12 }}>
          <View style={{ flex: 1 }}>
            <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>{t('contacts.muteNotifs')}</AppText>
            <AppText variant="caption" color={colors.textSecondary}>{mute.label}</AppText>
          </View>
          <Toggle
            value={mute.on}
            label={t('contacts.muteNotifs')}
            onChange={(v) => {
              if (!members.length) return toast(auto ? t('contacts.noChatsNow') : t('contacts.addChatsFirst'));
              // on: mute every chat (also the ones still unmuted when only some were); off: unmute all
              muteChats(members.filter((c) => !!c.muted !== v).map((c) => c.id), v);
            }}
          />
        </View>
        <BottomInset />
      </ScrollView>
      <ConfirmDialog
        visible={confirm}
        title={t('misc.deleteListTitle', { title })}
        message={preset
          ? t('contacts.presetDeleteMsg')
          : t('contacts.listDeleteMsg')}
        confirmLabel={t('common.delete')}
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          if (list) chatListStore.remove(list.id);
          else if (preset) chatListStore.removeFilter(preset);
          nav.back();
        }}
      />
    </Screen>
  );
}
