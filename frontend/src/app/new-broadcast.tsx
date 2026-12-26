import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Check } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Checkbox, Fab, SearchBar } from '@/components/Controls';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { MAX_BROADCAST } from '@/lib/broadcasts';
import { createList, updateList, useBroadcasts } from '@/lib/broadcastStore';
import { nav } from '@/lib/nav';
import { useContacts } from '@/lib/useContacts';
import { useApp } from '@/store/AppStore';
import { compareText, t } from '@/i18n';
import { colors, fonts } from '@/theme';
import { errorText } from '@/services/api';
import { useFlightLock } from '@/lib/flightLock';

/** New broadcast list (or edit one): a name and up to 256 people. */
export default function NewBroadcast() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { state, toast } = useApp();
  const insets = useSafeAreaInsets();
  const data = useBroadcasts();
  const existing = data.lists.find((l) => l.id === id);
  const [name, setName] = useState(existing?.name ?? '');
  const [picked, setPicked] = useState<string[]>(existing?.members ?? []);
  const [q, setQ] = useState('');
  const lock = useFlightLock();
  const [saved, setSaved] = useState(false);
  const { book } = useContacts();

  const people = useMemo(() => {
    const blocked = new Set(state.blocked);
    const term = q.trim().toLowerCase();
    const chatPeople = state.chats.filter((c) => c.type === 'direct' && !c.isSelf && c.accepted !== false).map((c) => c.avatarId);
    const ids = [...new Set([...picked, ...chatPeople, ...(book?.onPingUp ?? []).map((r) => r.user.id)])].filter((x) => x !== 'me' && !blocked.has(x));
    return ids.filter((x) => !term || getPerson(x).name.toLowerCase().includes(term)).sort((a, b) => compareText(getPerson(a).name, getPerson(b).name));
  }, [state.chats, state.blocked, book, picked, q]);

  const toggle = (x: string) => {
    if (picked.includes(x)) return setPicked((p) => p.filter((y) => y !== x));
    if (picked.length >= MAX_BROADCAST) return toast(t('msgExtras.maxPeople', { max: MAX_BROADCAST }));
    setPicked((p) => [...p, x]);
  };
  // a double tap on ✓ must not create two lists
  const save = () => lock.run(async () => {
    try {
      if (saved) return;
      if (existing) {
        await updateList(existing.id, { name, members: picked });
        setSaved(true);
        router.back();
      } else {
        const l = await createList(name, picked);
        setSaved(true);
        router.back();
        nav.push({ pathname: '/broadcast/[id]', params: { id: l.id } });
      }
    } catch (e) {
      toast(errorText(e, undefined, { local: true }));
    }
  });

  return (
    <Screen>
      <Header title={existing ? t('msgExtras.editList') : t('msgExtras.newBroadcast')} subtitle={t('msgExtras.selectedOf', { n: picked.length, max: MAX_BROADCAST })} />
      <View style={{ paddingHorizontal: 16, paddingTop: 10, gap: 8 }}>
        <TextInput value={name} onChangeText={setName} placeholder={t('msgExtras.listNamePlaceholder')} placeholderTextColor={colors.textSecondary} maxLength={60}
          accessibilityLabel={t('msgExtras.listName')} style={{ color: colors.text, fontFamily: fonts.regular, fontSize: 15.5, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border }} />
        <AppText variant="caption" color={colors.textSecondary}>
          {t('msgExtras.broadcastExplain')}
        </AppText>
      </View>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
        <SearchBar value={q} onChangeText={setQ} placeholder={t('msgExtras.searchPeople')} />
      </View>
      <FlatList
        data={people}
        keyExtractor={(x) => x}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 90 }}
        renderItem={({ item }) => (
          <Pressable onPress={() => toggle(item)} accessibilityRole="checkbox" accessibilityState={{ checked: picked.includes(item) }}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
            <Avatar id={item} size={42} />
            <AppText style={{ flex: 1, fontFamily: fonts.medium, fontSize: 15 }} numberOfLines={1}>{getPerson(item).name}</AppText>
            <Checkbox value={picked.includes(item)} round label={getPerson(item).name} />
          </Pressable>
        )}
      />
      {picked.length && !saved ? <Fab icon={Check} label={existing ? t('common.save') : t('msgExtras.createList')} onPress={() => void save()} style={{ position: 'absolute', right: 16, bottom: insets.bottom + 16 }} /> : null}
    </Screen>
  );
}
