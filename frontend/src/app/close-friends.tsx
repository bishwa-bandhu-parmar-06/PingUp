import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Check, Heart, WifiOff } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button, EmptyState, SearchBar } from '@/components/Controls';
import { useLatest } from '@/components/editor/EditCanvas';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { t } from '@/i18n';
import type { UserId } from '@/data/types';
import { makeQuery, matchOnPingUp } from '@/lib/contactSearch';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** Status › Close friends: tick who sees the statuses you post to "Close friends". ✓ saves. */
export default function CloseFriends() {
  const { state, getCloseFriends, setCloseFriends, toast } = useApp();
  const { book } = useContacts();
  const [q, setQ] = useState('');
  const { ids: people } = usePeople('');
  const [picked, setPicked] = useState<UserId[] | null>(null);
  /** the list as loaded — orders the rows (ticking must not make them jump) */
  const [initial, setInitial] = useState<UserId[]>([]);
  const [saving, setSaving] = useState(false);

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // `picked` stays null until the real list has loaded: saving before that would wipe it. Loaded once (through a
  // ref): loading again on a store update would drop ticks that aren't saved yet
  const latest = useLatest({ getCloseFriends });
  useEffect(() => {
    let live = true;
    void latest().getCloseFriends().catch(() => null).then((ids) => {
      if (!live) return;
      if (!ids) return setFailed(true);
      setPicked(ids);
      setInitial(ids);
    });
    return () => { live = false; };
  }, [latest, attempt]);

  const rows = useMemo(() => {
    const query = makeQuery(q);
    // blocked people never see my statuses, so they aren't offered here either
    const seen = new Set<string>(state.blocked);
    const out: { id: UserId; name: string }[] = [];
    for (const r of book?.onPingUp ?? []) {
      if (seen.has(r.user.id) || (query && !matchOnPingUp(r, query))) continue;
      seen.add(r.user.id);
      out.push({ id: r.user.id, name: r.contactName.trim() || r.user.name });
    }
    const t = q.trim().toLowerCase();
    for (const id of people) {
      if (id === 'me' || seen.has(id)) continue;
      const name = getPerson(id).name;
      if (t && !name.toLowerCase().includes(t)) continue;
      seen.add(id);
      out.push({ id, name });
    }
    // close friends first, then A–Z
    const on = new Set(initial);
    return out.sort((a, b) => Number(on.has(b.id)) - Number(on.has(a.id)) || a.name.localeCompare(b.name));
  }, [book, people, q, initial, state.blocked]);

  const toggle = (id: UserId) => setPicked((p) => (p ? (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]) : p));
  const save = async () => {
    if (!picked || saving) return;
    setSaving(true);
    const r = await setCloseFriends(picked);
    setSaving(false);
    if (r) {
      toast(r.length ? t('status.cfSaved', { count: r.length }) : t('status.cfCleared'));
      router.back();
    }
  };

  return (
    <Screen>
      <Header
        title={t('status.closeFriends')}
        subtitle={picked ? t('common.selected', { count: picked.length }) : undefined}
        right={saving ? <ActivityIndicator color={colors.accentText} style={{ marginRight: 12 }} /> : !picked ? undefined : <IconButton icon={Check} label={t('status.saveCF')} onPress={() => void save()} />}
      />
      <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 16, paddingTop: 4, lineHeight: 18 }}>
        {t('status.cfNote')}
      </AppText>
      <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4 }}>
        <SearchBar placeholder={t('status.searchContacts')} value={q} onChangeText={setQ} />
      </View>
      {picked === null && failed ? (
        <View style={{ flex: 1, paddingHorizontal: 32 }}>
          <EmptyState icon={WifiOff} title={t('status.couldntLoadCF')} sub={t('status.checkConnection')} />
          <Button title={t('common.retry')} onPress={() => { setFailed(false); setAttempt((n) => n + 1); }} />
          <BottomInset extra={24} />
        </View>
      ) : picked === null ? (
        <ActivityIndicator color={colors.accentText} style={{ marginTop: 32 }} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ flexGrow: 1 }}
          ListEmptyComponent={<EmptyState icon={Heart} title={q.trim() ? t('status.noResults', { q: q.trim() }) : t('status.noContacts')} sub={q.trim() ? undefined : t('status.peopleYouChat')} />}
          renderItem={({ item }) => {
            const on = picked.includes(item.id);
            return (
              <Pressable onPress={() => toggle(item.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={item.name}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? colors.raised : 'transparent' })}>
                <Avatar id={item.id} size={46} />
                <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 16 }} numberOfLines={1}>{item.name}</AppText>
                <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: on ? 0 : 2, borderColor: colors.textSecondary, backgroundColor: on ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  {on ? <Check size={15} color={colors.white} strokeWidth={3} /> : null}
                </View>
              </Pressable>
            );
          }}
          ListFooterComponent={<BottomInset extra={16} />}
        />
      )}
    </Screen>
  );
}
