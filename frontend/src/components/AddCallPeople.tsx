import React, { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check, UserPlus, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { IconButton } from '@/components/IconButton';
import { getPerson } from '@/data/people';
import type { UserId } from '@/data/types';
import { isGroupId } from '@/lib/calls';
import { requireOnline } from '@/lib/connectivity';
import { searchBook } from '@/lib/contactSearch';
import { MAX_CALL_PEOPLE } from '@/lib/groupCall';
import { addableCount, toggleCallPick } from '@/lib/rtc/addPeople';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { LIMITS } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts, radii } from '@/theme';

/** "Add participant" on a 1-to-1 voice / video call: pick up to 2 more people (calls hold 4). */
export function AddCallPeople({ visible, peerId, onClose }: { visible: boolean; peerId: UserId; onClose: () => void }) {
  const { state, toast, callControls } = useApp();
  const insets = useSafeAreaInsets();
  const { book } = useContacts();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<UserId[]>([]);
  const [busy, setBusy] = useState(false);
  const { ids: people } = usePeople(q);

  const savedName = useMemo(() => new Map((book?.onPingUp ?? []).map((r) => [r.user.id, r.contactName.trim() || r.user.name])), [book]);
  const nameOf = (id: UserId) => savedName.get(id) ?? getPerson(id).name;
  const firstOf = (id: UserId) => nameOf(id).split(' ')[0];
  const rules = { inCall: ['me', peerId], blocked: state.blocked, roomMax: MAX_CALL_PEOPLE, nameOf: firstOf };
  const max = addableCount(rules);

  const rows = useMemo(() => {
    const found = searchBook(book, q);
    const contacts = found.onPingUp.map((r) => r.user.id).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const seen = new Set<string>();
    return [...contacts, ...people].filter((id) => {
      if (seen.has(id) || id === 'me' || id === peerId || isGroupId(id) || state.blocked.includes(id)) return false;
      seen.add(id);
      return true;
    });
    // nameOf only reads current values
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, q, people, peerId, state.blocked, savedName]);

  const close = () => {
    setQ('');
    setPicked([]);
    onClose();
  };
  const toggle = (id: UserId) => {
    const r = toggleCallPick(picked, id, rules);
    if ('error' in r) toast(r.error);
    else setPicked(r.picked);
  };
  const add = async () => {
    if (!picked.length || busy) return;
    if (!requireOnline()) return;
    setBusy(true);
    const ok = await callControls.addPeople(picked);
    setBusy(false);
    if (ok) close();
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginHorizontal: 12, marginTop: 8, paddingHorizontal: 4, height: 54, borderRadius: radii.pill, backgroundColor: colors.raised }}>
          <IconButton icon={ArrowLeft} label={t('callScreen.backToCall')} onPress={close} />
          <TextInput
            value={q}
            onChangeText={setQ}
            autoCorrect={false}
            autoCapitalize="none"
            maxLength={LIMITS.search.max}
            placeholder={t('callScreen.addPlaceholder')}
            placeholderTextColor={colors.textTertiary}
            selectionColor={colors.accentText}
            style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 0, paddingHorizontal: 4 }}
            accessibilityLabel={t('callScreen.searchToAdd')}
            returnKeyType="search"
          />
          {q ? <IconButton icon={X} label={t('calls.clear')} onPress={() => setQ('')} /> : null}
        </View>

        <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border, minHeight: 46, justifyContent: 'center' }}>
          {picked.length ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingRight: 12 }}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 12, gap: 14 }}>
                {picked.map((id) => (
                  <Pressable key={id} onPress={() => toggle(id)} accessibilityRole="button" accessibilityLabel={t('calls.removeName', { name: firstOf(id) })} style={{ alignItems: 'center', width: 60 }}>
                    <View>
                      <Avatar id={id} size={52} />
                      <View style={{ position: 'absolute', right: -2, bottom: -2, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.borderStrong, borderWidth: 2, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
                        <X size={11} color={colors.text} strokeWidth={3} />
                      </View>
                    </View>
                    <AppText variant="caption" numberOfLines={1} color={colors.textSecondary} style={{ marginTop: 4 }}>{firstOf(id)}</AppText>
                  </Pressable>
                ))}
              </ScrollView>
              <Pressable onPress={() => void add()} disabled={busy} accessibilityRole="button" accessibilityLabel={picked.length === 1 ? t('callScreen.addNameToCall', { name: firstOf(picked[0]) }) : t('callScreen.addCountToCall', { count: picked.length })} hitSlop={4}
                style={({ pressed }) => ({ width: 52, height: 52, borderRadius: 26, backgroundColor: pressed ? colors.accentHover : colors.accent, alignItems: 'center', justifyContent: 'center', marginLeft: 8 })}>
                {busy ? <ActivityIndicator color={colors.white} /> : <UserPlus size={22} color={colors.white} />}
              </Pressable>
            </View>
          ) : (
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', paddingVertical: 12 }}>
              {t('callScreen.addUpToStays', { count: max, name: firstOf(peerId) })}
            </AppText>
          )}
        </View>

        <FlatList
          data={rows}
          keyExtractor={(id) => id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          ListEmptyComponent={<AppText color={colors.textSecondary} style={{ paddingHorizontal: 16, paddingVertical: 16 }}>{q.trim() ? t('calls.noResults', { q: q.trim() }) : t('callScreen.searchOnPingUp')}</AppText>}
          renderItem={({ item }) => {
            const on = picked.includes(item);
            const sub = getPerson(item).about;
            return (
              <Pressable onPress={() => toggle(item)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={nameOf(item)}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? colors.raised : 'transparent' })}>
                <Avatar id={item} size={46} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} numberOfLines={1}>{nameOf(item)}</AppText>
                  {sub ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{sub}</AppText> : null}
                </View>
                <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: on ? 0 : 2, borderColor: colors.textSecondary, backgroundColor: on ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  {on ? <Check size={15} color={colors.white} strokeWidth={3} /> : null}
                </View>
              </Pressable>
            );
          }}
        />
      </View>
    </Modal>
  );
}
