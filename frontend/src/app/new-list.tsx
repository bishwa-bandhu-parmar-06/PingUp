import React, { useMemo, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check, Equal, Plus, Smile, Trash2, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Checkbox, SearchBar } from '@/components/Controls';
import type { Chat } from '@/data/types';
import { chatListStore } from '@/lib/chatListStore';
import { useChatLock } from '@/lib/chatLock';
import { chatsToMuteOnAdd, cleanListName, LIST_NAME_MAX, listNameProblem, MAX_LISTS, orderFavorites } from '@/lib/chatLists';
import { useDragReorder } from '@/components/useDragReorder';
import { useDiscardGuard } from '@/components/UiDiscardGuard';
import { IconButton } from '@/components/IconButton';
import { closeSheet } from '@/lib/closeSheet';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';
import { sortChats } from '@/store/reducer';
import { colors, fonts, radii, rgba } from '@/theme';
import { t } from '@/i18n';

/** an included chat's row in Edit (fixed height: the drag handle swaps rows by it) */
const ROW = 68;

const EMOJIS = ['💼', '👨‍👩‍👧', '❤️', '🎓', '🏠', '⭐', '🎉', '⚽', '🎮', '✈️', '🛒', '💰', '📚', '🍕', '🎵', '🙏', '💀'];

/** WhatsApp Lists, as a bottom sheet. */
export default function NewList() {
  const { id, step: startStep, add } = useLocalSearchParams<{ id?: string; step?: string; add?: string }>();
  const favorites = id === 'favorites';
  const editing = id && !favorites ? chatListStore.find(id) : undefined;
  const isEdit = favorites || !!editing;
  const insets = useSafeAreaInsets();
  const { state, toast, favoriteChats, muteChats } = useApp();
  const { locked } = useChatLock();
  // where the edit started (Favorites: the chats starred as favorite right now, in their saved order)
  const [startIds] = useState<string[]>(() => (favorites ? orderFavorites(sortChats(state.chats.filter((c) => c.favorite)), chatListStore.prefs().favOrder).map((c) => c.id) : editing?.chatIds ?? []));
  const [step, setStep] = useState<'main' | 'chats'>(startStep === 'chats' ? 'chats' : 'main');
  const [name, setName] = useState(favorites ? t('contacts.presetFavorites') : editing?.name ?? '');
  const [emojiOpen, setEmojiOpen] = useState(false);
  // `add` (New list from the chat selection's "Add to list"): those chats start picked
  const [picked, setPicked] = useState<string[]>(() => (isEdit || !add ? startIds : [...new Set(add.split(',').filter((cid) => state.chats.some((c) => c.id === cid)))]));
  const [q, setQ] = useState('');
  // what the sheet opened with: leaving with a different name or chat set asks "Discard changes?"
  const [initial] = useState(() => ({ name, picked }));
  const guard = useDiscardGuard(name !== initial.name || picked.join('|') !== initial.picked.join('|'));

  const problem = favorites ? '' : listNameProblem(name, chatListStore.get(), editing?.id);
  const chatById = (cid: string) => state.chats.find((c) => c.id === cid);
  const included = picked.map(chatById).filter((c): c is Chat => !!c);
  const chats = useMemo(() => {
    const term = q.trim().toLowerCase();
    return sortChats(state.chats.filter((c) => (!c.archived && !locked.has(c.id)) || picked.includes(c.id))).filter((c) => !term || c.title.toLowerCase().includes(term));
  }, [state.chats, locked, q, picked]);

  const toggle = (cid: string) => setPicked((p) => (p.includes(cid) ? p.filter((x) => x !== cid) : [...p, cid]));
  // drag ≡ reorders the included chats (only those still around; gone ones are dropped on save anyway)
  const includedIds = included.map((c) => c.id);
  const { drag, handlers } = useDragReorder(includedIds, setPicked, ROW);

  function toChats() {
    if (problem) return toast(problem);
    if (!isEdit && chatListStore.full) return toast(t('contacts.listMax', { max: MAX_LISTS }));
    setStep('chats');
  }
  function save() {
    if (problem) return toast(problem);
    const ids = picked.filter((cid) => !!chatById(cid));
    // a muted list stays muted: chats added to it are muted as well
    const mute = isEdit ? chatsToMuteOnAdd(startIds.map(chatById).filter((c): c is Chat => !!c), ids) : [];
    if (mute.length) muteChats(mute, true);
    if (favorites) {
      const add = ids.filter((cid) => !startIds.includes(cid));
      const drop = startIds.filter((cid) => !ids.includes(cid));
      if (add.length) favoriteChats(add, true);
      if (drop.length) favoriteChats(drop, false);
      chatListStore.setFavOrder(ids);
      toast(ids.join('|') !== startIds.join('|') ? t('contacts.favUpdated') : t('contacts.noChanges'));
      return guard.leave(closeSheet);
    }
    const list = { id: editing?.id ?? `l${nowMs().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: cleanListName(name), chatIds: ids };
    chatListStore.save(list);
    toast(editing ? t('contacts.listUpdated') : t('contacts.listAdded', { name: list.name }));
    guard.leave(closeSheet);
  }

  // the picker is a step of New list; for Edit it returns to the sheet (or saves when opened straight on it)
  const pickerDone = () => {
    if (!isEdit || startStep === 'chats') return save();
    setStep('main');
  };
  const headerTitle = step === 'chats' ? (favorites ? t('contacts.presetFavorites') : cleanListName(name) || t('contacts.addPeopleGroups')) : isEdit ? t('common.edit') : t('contacts.newList');
  const closes = !(step === 'chats' && startStep !== 'chats');
  const leftAction = closes ? closeSheet : () => setStep('main');

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ flex: 1, marginTop: insets.top + 8, backgroundColor: colors.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: 'hidden' }}>
        <View style={{ alignItems: 'center', paddingTop: 10 }}>
          <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.textTertiary }} />
        </View>
        {/* above the content (zIndex/elevation): the keyboard-avoiding body can never sit over ✕ / ✓ */}
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, height: 64, zIndex: 10, elevation: 10, backgroundColor: colors.surface }}>
          <IconButton icon={closes ? X : ArrowLeft} size={closes ? 26 : 24} box={48} label={closes ? t('common.close') : t('common.back')} onPress={leftAction} />
          <View style={{ flex: 1, alignItems: 'center' }} pointerEvents="none">
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 20 }} numberOfLines={1}>{headerTitle}</AppText>
            {step === 'chats' ? <AppText variant="caption" color={colors.textSecondary}>{picked.length ? t('common.selected', { count: picked.length }) : t('contacts.addPeopleGroups')}</AppText> : null}
          </View>
          {isEdit && step === 'main' ? (
            <View style={{ opacity: problem ? 0.4 : 1 }} pointerEvents={problem ? 'none' : 'auto'}>
              <IconButton icon={Check} size={26} box={48} label={t('contacts.saveList')} onPress={save} />
            </View>
          ) : <View style={{ width: 48 }} />}
        </View>

        {step === 'main' ? (
          <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
            <ScrollView scrollEnabled={!drag} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingTop: 12, paddingBottom: 16 }}>
              {favorites ? null : (
                <View style={{ paddingHorizontal: 20 }}>
                  {isEdit ? null : <AppText color={colors.textSecondary} style={{ marginBottom: 10 }}>{t('contacts.listName')}</AppText>}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <TextInput
                      value={name}
                      onChangeText={(v) => setName(v.slice(0, LIST_NAME_MAX + 4))}
                      placeholder={t('contacts.listPlaceholder')}
                      placeholderTextColor={colors.textTertiary}
                      autoFocus={!isEdit}
                      maxLength={LIST_NAME_MAX + 4}
                      returnKeyType={isEdit ? 'done' : 'next'}
                      onSubmitEditing={isEdit ? undefined : toChats}
                      accessibilityLabel={t('contacts.listName')}
                      style={{ flex: 1, height: 56, borderRadius: radii.chip, borderWidth: 1.5, borderColor: name ? colors.accentText : colors.border, color: colors.text, fontFamily: fonts.regular, fontSize: 17, paddingHorizontal: 16 }}
                    />
                    <Pressable onPress={() => setEmojiOpen((o) => !o)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('contacts.addEmoji')}>
                      <Smile size={28} color={emojiOpen ? colors.accentText : colors.textSecondary} />
                    </Pressable>
                  </View>
                  {emojiOpen ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
                      {EMOJIS.map((e) => (
                        <Pressable key={e} onPress={() => setName((n) => Array.from(`${n.trimEnd()}${n.trim() ? ' ' : ''}${e}`).slice(0, LIST_NAME_MAX + 4).join(''))} accessibilityRole="button" accessibilityLabel={t('misc.addEmojiA11y', { emoji: e })}
                          style={({ pressed }) => ({ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.raised : 'transparent' })}>
                          <AppText style={{ fontSize: 22 }}>{e}</AppText>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                  {(name && problem && problem !== t('contacts.listNameEmpty')) || !isEdit ? (
                    <AppText variant="caption" color={name && problem ? colors.danger : colors.textSecondary} style={{ marginTop: 12, fontSize: 14, lineHeight: 20 }}>
                      {name && problem && problem !== t('contacts.listNameEmpty') ? problem : t('contacts.listHelp')}
                    </AppText>
                  ) : null}
                </View>
              )}

              {isEdit ? (
                <View style={{ marginTop: favorites ? 0 : 12 }}>
                  <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingVertical: 8, fontSize: 14 }}>{t('contacts.included')}</AppText>
                  <Pressable onPress={() => setStep('chats')} accessibilityRole="button"
                    style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}>
                    <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
                      <Plus size={24} color={colors.white} />
                    </View>
                    <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>{t('contacts.addPeopleGroups')}</AppText>
                  </Pressable>
                  {included.length > 1 ? (
                    <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 2 }}>{t('contacts.dragHint')}</AppText>
                  ) : null}
                  {included.map((c) => {
                    const dragging = drag?.key === c.id;
                    return (
                      <View key={c.id}
                        style={{
                          height: ROW, flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 20, paddingRight: 4,
                          backgroundColor: dragging ? colors.raised : colors.surface, zIndex: dragging ? 2 : 0, elevation: dragging ? 8 : 0,
                          transform: [{ translateY: dragging ? drag.offset : 0 }],
                        }}>
                        <Avatar id={c.avatarId} size={48} />
                        <AppText style={{ flex: 1, fontFamily: fonts.medium, fontSize: 16 }} numberOfLines={1}>{c.isSelf ? t('contacts.nameYou', { name: state.profile.name }) : c.title}</AppText>
                        <Pressable onPress={() => toggle(c.id)} hitSlop={6} accessibilityRole="button" accessibilityLabel={t('contacts.removeFromList', { name: c.title })}
                          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                          <Trash2 size={22} color={colors.textSecondary} />
                        </Pressable>
                        {included.length > 1 ? (
                          <View {...handlers(c.id)} accessibilityLabel={t('contacts.dragMove', { name: c.title })} style={{ width: 44, height: ROW, alignItems: 'center', justifyContent: 'center' }}>
                            <Equal size={24} color={dragging ? colors.accentText : colors.textSecondary} />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </ScrollView>
            {isEdit ? null : (
              <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: insets.bottom + 12 }}>
                <Pressable onPress={toChats} disabled={!!problem} accessibilityRole="button" accessibilityState={{ disabled: !!problem }}
                  style={({ pressed }) => ({ height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: problem ? colors.raised : pressed ? colors.accentHover : colors.accent })}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={problem ? colors.textTertiary : colors.white}>{t('contacts.addPeopleGroups')}</AppText>
                </Pressable>
              </View>
            )}
          </KeyboardAvoidingView>
        ) : (
          <View style={{ flex: 1 }}>
            <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
              <SearchBar placeholder={t('contacts.searchPeopleGroups')} value={q} onChangeText={setQ} />
            </View>
            <FlatList
              data={chats}
              keyExtractor={(c) => c.id}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={<AppText color={colors.textSecondary} style={{ textAlign: 'center', padding: 32 }}>{q.trim() ? t('contacts.noChatsMatch', { q: q.trim() }) : t('contacts.noChatsYet')}</AppText>}
              renderItem={({ item: c }) => {
                const on = picked.includes(c.id);
                return (
                  <Pressable onPress={() => toggle(c.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }}
                    style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 9, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}>
                    <Avatar id={c.avatarId} size={46} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }} numberOfLines={1}>{c.isSelf ? t('contacts.nameYou', { name: state.profile.name }) : c.title}</AppText>
                      <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{c.type === 'group' ? t('common.group') : c.archived ? t('contacts.archived') : t('contacts.chat')}</AppText>
                    </View>
                    <Checkbox label={c.title} round value={on} onChange={() => toggle(c.id)} />
                  </Pressable>
                );
              }}
            />
            <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: insets.bottom + 12 }}>
              <Pressable onPress={pickerDone} accessibilityRole="button"
                style={({ pressed }) => ({ height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.accentHover : colors.accent })}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={colors.white}>
                  {isEdit ? (startStep === 'chats' ? t('common.save') : t('common.done')) : picked.length ? t('contacts.createListN', { count: picked.length }) : t('contacts.createEmpty')}
                </AppText>
              </Pressable>
            </View>
          </View>
        )}
      </View>
      {guard.dialog}
    </View>
  );
}
