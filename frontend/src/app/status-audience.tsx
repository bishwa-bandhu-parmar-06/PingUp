import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, SectionList, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, ListChecks, Search, Users, WifiOff } from 'lucide-react-native';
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
import { PAGES, privacy, type ListKey } from '@/lib/privacySettings';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const FREQUENT = 8;
type Kind = 'except' | 'only';
interface Person { id: UserId; name: string }

const SETTINGS: ListKey[] = ['lastSeen', 'avatar', 'about', 'groups'];

/** The "My contacts except…" contact picker. */
export default function StatusAudiencePick() {
  const params = useLocalSearchParams<{ kind?: string; setting?: string }>();
  const setting = SETTINGS.includes(params.setting as ListKey) ? (params.setting as ListKey) : null;
  const kind: Kind = !setting && params.kind === 'only' ? 'only' : 'except';
  const hide = kind === 'except';
  const { state, getStatusAudience, setStatusAudience, toast } = useApp();
  const { book } = useContacts();
  const { ids: chatPeople } = usePeople('');
  /** null until the real list has loaded: saving a list that never loaded would wipe it */
  const [picked, setPicked] = useState<UserId[] | null>(null);
  /** the list as loaded: puts those people first without rows jumping while ticking */
  const [initial, setInitial] = useState<UserId[]>([]);
  const [failed, setFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);

  // read through a ref: loading again on a store update would drop ticks that aren't saved yet
  const latest = useLatest({ getStatusAudience, live: state.live });
  const load = useCallback(async (): Promise<UserId[] | null> => {
    if (!setting) return (await latest().getStatusAudience())?.[kind] ?? null;
    if (!latest().live) return privacy.get().choices.exceptions[setting];
    return (await privacy.refresh()) ? privacy.get().choices.exceptions[setting] : null;
  }, [latest, kind, setting]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void load().catch(() => null).then((list) => {
      if (!live) return;
      if (!list) return setFailed(true);
      setPicked(list);
      setInitial(list);
    });
    return () => { live = false; };
  }, [load, attempt]);

  /** everyone who could see a status: saved contacts on PingUp + people you chat with */
  const everyone = useMemo(() => {
    const seen = new Set<string>();
    const out: Person[] = [];
    for (const r of book?.onPingUp ?? []) {
      if (seen.has(r.user.id)) continue;
      seen.add(r.user.id);
      out.push({ id: r.user.id, name: r.contactName.trim() || r.user.name });
    }
    for (const id of chatPeople) {
      if (id === 'me' || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: getPerson(id).name });
    }
    return out.filter((p) => !state.blocked.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  }, [book, chatPeople, state.blocked]);

  const sections = useMemo(() => {
    const query = makeQuery(q);
    const needle = q.trim().toLowerCase();
    const rowFor = new Map((book?.onPingUp ?? []).map((r) => [r.user.id, r]));
    const match = (p: Person) => {
      if (!needle) return true;
      const r = rowFor.get(p.id);
      return r && query ? matchOnPingUp(r, query) : p.name.toLowerCase().includes(needle);
    };
    const list = everyone.filter(match);
    const first = new Set(initial);
    const top = list.filter((p) => first.has(p.id));
    const rest = list.filter((p) => !first.has(p.id));
    if (hide || needle) return [{ key: 'top', title: '', data: top }, { key: 'all', title: needle ? t('status.contacts') : '', data: rest }].filter((s) => s.data.length);
    // Share with…: the people you talk to most, then everyone else
    const byId = new Map(rest.map((p) => [p.id, p]));
    const freq: Person[] = [];
    for (const c of state.chats) {
      if (freq.length >= FREQUENT) break;
      if (c.type !== 'direct' || c.isSelf || !c.avatarId) continue;
      const p = byId.get(c.avatarId);
      if (p && !freq.includes(p)) freq.push(p);
    }
    const freqIds = new Set(freq.map((p) => p.id));
    return [
      { key: 'top', title: '', data: top },
      { key: 'freq', title: t('status.frequentlyContacted'), data: freq },
      { key: 'all', title: t('status.contacts'), data: rest.filter((p) => !freqIds.has(p.id)) },
    ].filter((s) => s.data.length);
  }, [everyone, q, initial, hide, state.chats, book]);

  const count = picked?.length ?? 0;
  const toggle = (id: UserId) => setPicked((p) => (p ? (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]) : p));
  const allOn = everyone.length > 0 && count >= everyone.length;
  const selectAll = () => setPicked((p) => (p ? (allOn ? [] : everyone.map((x) => x.id)) : p));

  const save = async () => {
    if (!picked || saving) return;
    if (setting) {
      setSaving(true);
      const ok = await privacy.save({ [setting]: 'except', exceptions: { [setting]: picked } });
      setSaving(false);
      if (!ok) return toast(t('status.couldntSave'));
      toast(picked.length ? t('status.contactsExcluded', { count: picked.length }) : t('status.allAllowed'));
      return router.back();
    }
    if (!hide && !picked.length) return toast(t('status.pickAtLeastOne'));
    setSaving(true);
    const r = await setStatusAudience({ audience: kind, [kind]: picked });
    setSaving(false);
    if (!r) return;
    toast(hide ? (picked.length ? t('status.hiddenFrom', { count: picked.length }) : t('status.contactsCanSee')) : t('status.sharedWithOnly', { count: picked.length }));
    router.back();
  };

  const tick = hide ? colors.danger : colors.accent;
  return (
    <Screen>
      <Header
        title={setting ? PAGES[setting].pickerTitle : hide ? t('status.hideFrom') : t('status.shareWith')}
        subtitle={picked === null ? undefined : hide ? t('status.contactsExcluded', { count }) : t('status.contactsSelected', { count })}
        right={
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={Search} label={t('status.searchContacts')} onPress={() => { setSearching((v) => !v); setQ(''); }} />
            <IconButton icon={ListChecks} label={allOn ? t('status.clearAll') : t('status.selectAll')} onPress={selectAll} color={allOn ? colors.accentText : undefined} />
          </View>
        }
      />
      {searching ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <SearchBar placeholder={t('status.searchNameNumber')} value={q} onChangeText={setQ} autoFocus />
        </View>
      ) : null}

      {picked === null && failed ? (
        <View style={{ flex: 1, paddingHorizontal: 32, paddingBottom: 110 }}>
          <EmptyState icon={WifiOff} title={t('status.couldntLoadList')} sub={t('status.checkConnection')} />
          <Button title={t('common.retry')} onPress={() => { setFailed(false); setAttempt((n) => n + 1); }} />
        </View>
      ) : picked === null ? (
        <ActivityIndicator color={colors.accentText} style={{ marginTop: 32 }} />
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(p) => p.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          stickySectionHeadersEnabled={false}
          contentContainerStyle={{ flexGrow: 1, paddingBottom: 110 }}
          renderSectionHeader={({ section }) => (section.title ? (
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 18, paddingBottom: 6, fontFamily: fonts.medium }}>{section.title}</AppText>
          ) : null)}
          ListEmptyComponent={<EmptyState icon={Users} title={q.trim() ? t('status.noResults', { q: q.trim() }) : t('status.noContacts')} sub={q.trim() ? undefined : t('status.contactsOnPingUpSub')} />}
          renderItem={({ item }) => {
            const on = picked.includes(item.id);
            return (
              <Pressable onPress={() => toggle(item.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={item.name}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: pressed ? colors.raised : 'transparent' })}>
                <Avatar id={item.id} size={50} />
                <AppText style={{ flex: 1, fontFamily: fonts.medium, fontSize: 16.5 }} numberOfLines={1}>{item.name}</AppText>
                <View style={{ width: 26, height: 26, borderRadius: 13, borderWidth: on ? 0 : 2, borderColor: colors.textSecondary, backgroundColor: on ? tick : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  {on ? <Check size={16} color={colors.white} strokeWidth={3} /> : null}
                </View>
              </Pressable>
            );
          }}
          ListFooterComponent={<BottomInset extra={16} />}
        />
      )}

      <View style={{ position: 'absolute', right: 16, bottom: 0 }} pointerEvents="box-none">
        <Pressable onPress={() => void save()} disabled={picked === null || saving} accessibilityRole="button" accessibilityLabel={t('common.save')}
          style={({ pressed }) => ({ marginBottom: 24, width: 60, height: 60, borderRadius: 18, backgroundColor: pressed ? colors.accentTint : colors.accent, alignItems: 'center', justifyContent: 'center', elevation: 8, opacity: picked === null ? 0.5 : 1 })}>
          {saving ? <ActivityIndicator color={colors.white} /> : <Check size={27} color={colors.white} strokeWidth={2.6} />}
        </Pressable>
        <BottomInset />
      </View>
    </Screen>
  );
}
