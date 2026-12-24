import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Check, Star } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, SearchBar, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { setFavourites, useCallFavourites } from '@/lib/callPrefs';
import { makeQuery, matchOnPingUp } from '@/lib/contactSearch';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

type Row = { kind: 'label'; key: string; text: string } | { kind: 'item'; key: string; id: string; name: string; sub?: string };

/** Favourites › Add people or groups: tick contacts and groups, ✓ adds them to the end of the list. */
export default function FavouritesAdd() {
  const { state } = useApp();
  const favs = useCallFavourites(state.live);
  const { book } = useContacts();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const term = q.trim().toLowerCase();
  const { ids: people } = usePeople(q);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const already = new Set(favs);
    const query = makeQuery(q);
    const hit = (name: string) => !term || name.toLowerCase().includes(term);

    const seen = new Set<string>();
    const contacts: Row[] = [];
    for (const r of book?.onPingUp ?? []) {
      const id = r.user.id;
      if (already.has(id) || seen.has(id) || (query && !matchOnPingUp(r, query))) continue;
      seen.add(id);
      contacts.push({ kind: 'item', key: `c-${id}`, id, name: r.contactName.trim() || r.user.name, sub: r.user.about ?? undefined });
    }
    for (const id of people) {
      if (id === 'me' || already.has(id) || seen.has(id)) continue;
      seen.add(id);
      const p = getPerson(id);
      contacts.push({ kind: 'item', key: `c-${id}`, id, name: p.name, sub: p.about });
    }
    contacts.sort((a, b) => (a.kind === 'item' && b.kind === 'item' ? a.name.localeCompare(b.name) : 0));
    if (contacts.length) out.push({ kind: 'label', key: 'l-c', text: t('calls.contacts') }, ...contacts);

    const groups = state.chats
      .filter((c) => c.type === 'group' && !c.left && !already.has(c.avatarId) && hit(c.title))
      .map<Row>((c) => ({ kind: 'item', key: `g-${c.avatarId}`, id: c.avatarId, name: c.title, sub: t('calls.members', { count: c.memberIds.length }) }));
    if (groups.length) out.push({ kind: 'label', key: 'l-g', text: t('calls.groups') }, ...groups);
    return out;
  }, [favs, book, people, state.chats, q, term]);

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const save = () => void setFavourites([...favs, ...picked]).then(() => router.back());

  return (
    <Screen>
      <Header
        title={t('calls.addToFav')}
        subtitle={picked.length ? t('common.selected', { count: picked.length }) : undefined}
        right={picked.length ? <IconButton icon={Check} label={t('calls.addToFav')} onPress={save} /> : undefined}
      />
      <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}>
        <SearchBar placeholder={t('calls.searchFav')} value={q} onChangeText={setQ} />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ flexGrow: 1 }}
        ListEmptyComponent={<EmptyState icon={Star} title={term ? t('calls.noResults', { q: q.trim() }) : t('calls.allFav')} sub={term ? undefined : t('calls.allFavSub')} />}
        renderItem={({ item }) => {
          if (item.kind === 'label') return <SectionLabel>{item.text}</SectionLabel>;
          const on = picked.includes(item.id);
          return (
            <Pressable onPress={() => toggle(item.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={item.name}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? colors.raised : 'transparent' })}>
              <Avatar id={item.id} size={46} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} numberOfLines={1}>{item.name}</AppText>
                {item.sub ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{item.sub}</AppText> : null}
              </View>
              <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: on ? 0 : 2, borderColor: colors.textSecondary, backgroundColor: on ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {on ? <Check size={15} color={colors.white} strokeWidth={3} /> : null}
              </View>
            </Pressable>
          );
        }}
        ListFooterComponent={<BottomInset extra={16} />}
      />
    </Screen>
  );
}
