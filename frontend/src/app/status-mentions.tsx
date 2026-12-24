import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, LayoutAnimation, Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { AtSign, Check, WifiOff, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button, EmptyState, SearchBar } from '@/components/Controls';
import { useLatest } from '@/components/editor/EditCanvas';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { t } from '@/i18n';
import type { UserId } from '@/data/types';
import { makeQuery, matchOnPingUp } from '@/lib/contactSearch';
import { MAX_STATUS_MENTIONS, statusMentions } from '@/lib/statusMentions';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const AVATAR = 46;
const animate = () => LayoutAnimation.configureNext(LayoutAnimation.create(160, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity));

/** Status composer › @ — "Select contacts" to mention: tick as many people as you like (only people who will see
 *  the status — your close friends when it's for Close friends), then ✓. */
export default function StatusMentions() {
  const { audience } = useLocalSearchParams<{ audience?: string }>();
  const closeOnly = audience === 'close_friends';
  const { state, getCloseFriends, toast } = useApp();
  const { book } = useContacts();
  const [q, setQ] = useState('');
  const { ids: people } = usePeople('');
  const [picked, setPicked] = useState<UserId[]>(() => statusMentions.get());
  const [closeFriends, setCloseFriends] = useState<UserId[] | null>(closeOnly ? null : []);

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latest = useLatest({ getCloseFriends });
  useEffect(() => {
    if (!closeOnly) return;
    let live = true;
    void latest().getCloseFriends().catch(() => null).then((ids) => {
      if (!live) return;
      if (ids) setCloseFriends(ids);
      else setFailed(true);
    });
    return () => { live = false; };
  }, [closeOnly, latest, attempt]);

  const savedName = useMemo(() => new Map((book?.onPingUp ?? []).map((r) => [r.user.id, r.contactName.trim() || r.user.name])), [book]);
  const nameOf = (id: UserId) => savedName.get(id) ?? getPerson(id).name;

  const rows = useMemo(() => {
    const query = makeQuery(q);
    const t = q.trim().toLowerCase();
    const allowed = closeOnly ? new Set(closeFriends ?? []) : null;
    const seen = new Set<string>();
    const out: { id: UserId; name: string; sub?: string }[] = [];
    for (const r of book?.onPingUp ?? []) {
      if (seen.has(r.user.id) || (query && !matchOnPingUp(r, query))) continue;
      seen.add(r.user.id);
      out.push({ id: r.user.id, name: r.contactName.trim() || r.user.name, sub: r.user.about ?? undefined });
    }
    for (const id of people) {
      if (id === 'me' || seen.has(id)) continue;
      const p = getPerson(id);
      if (t && !p.name.toLowerCase().includes(t) && !p.username.toLowerCase().includes(t.replace(/^@/, ''))) continue;
      seen.add(id);
      out.push({ id, name: p.name, sub: p.about || undefined });
    }
    return out
      .filter((p) => !state.blocked.includes(p.id) && (!allowed || allowed.has(p.id)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [book, people, q, closeOnly, closeFriends, state.blocked]);

  const toggle = (id: UserId) => {
    if (!picked.includes(id) && picked.length >= MAX_STATUS_MENTIONS) return toast(t('status.mentionLimit', { count: MAX_STATUS_MENTIONS }));
    animate();
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  };
  const done = () => {
    statusMentions.set(picked);
    router.back();
  };

  return (
    <Screen>
      <Header
        title={t('status.mentionContacts')}
        subtitle={picked.length ? t('common.selected', { count: picked.length }) : closeOnly ? t('status.yourCloseFriends') : t('status.peopleWhoCanSee')}
      />
      <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 }}>
        <SearchBar placeholder={t('status.searchNameNumber')} value={q} onChangeText={setQ} autoFocus={false} />
      </View>

      {/* picked people: tap to remove */}
      {picked.length ? (
        <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 10, gap: 14 }}>
            {picked.map((id) => (
              <Pressable key={id} onPress={() => toggle(id)} accessibilityRole="button" accessibilityLabel={t('status.removeName', { name: nameOf(id) })} style={{ alignItems: 'center', width: 60 }}>
                <View>
                  <Avatar id={id} size={52} />
                  <View style={{ position: 'absolute', right: -2, bottom: -2, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.borderStrong, borderWidth: 2, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
                    <X size={11} color={colors.text} strokeWidth={3} />
                  </View>
                </View>
                <AppText variant="caption" numberOfLines={1} color={colors.textSecondary} style={{ marginTop: 4 }}>{nameOf(id).split(' ')[0]}</AppText>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {closeFriends === null && failed ? (
        <View style={{ flex: 1, paddingHorizontal: 32 }}>
          <EmptyState icon={WifiOff} title={t('status.couldntLoadCF')} sub={t('status.checkConnection')} />
          <Button title={t('common.retry')} onPress={() => { setFailed(false); setAttempt((n) => n + 1); }} />
          <BottomInset extra={24} />
        </View>
      ) : closeFriends === null ? (
        <ActivityIndicator color={colors.accentText} style={{ marginTop: 32 }} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ flexGrow: 1, paddingBottom: 96 }}
          ListHeaderComponent={rows.length ? <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6, fontFamily: fonts.medium }}>{closeOnly ? t('status.closeFriends') : t('status.contactsOnPingUp')}</AppText> : undefined}
          ListEmptyComponent={
            <EmptyState
              icon={AtSign}
              title={q.trim() ? t('status.noResults', { q: q.trim() }) : closeOnly ? t('status.noCloseFriends') : t('status.noContactsToMention')}
              sub={q.trim() ? undefined : closeOnly ? t('status.addCloseFirst') : t('status.peopleYouChat')}
            />
          }
          renderItem={({ item }) => {
            const on = picked.includes(item.id);
            return (
              <Pressable onPress={() => toggle(item.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={item.name}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? colors.raised : 'transparent' })}>
                <Avatar id={item.id} size={AVATAR} />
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
      )}

      {/* ✓ — hand the selection back to the composer */}
      <View style={{ position: 'absolute', right: 16, bottom: 0 }} pointerEvents="box-none">
        <Pressable onPress={done} accessibilityRole="button" accessibilityLabel={picked.length ? t('status.doneMention', { count: picked.length }) : t('common.done')}
          style={({ pressed }) => ({ marginBottom: 24, width: 58, height: 58, borderRadius: 18, backgroundColor: pressed ? colors.accentTint : colors.accent, alignItems: 'center', justifyContent: 'center', elevation: 8 })}>
          <Check size={26} color={colors.white} strokeWidth={2.6} />
        </Pressable>
        <BottomInset />
      </View>
    </Screen>
  );
}
