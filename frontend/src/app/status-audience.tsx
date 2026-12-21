import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, SectionList, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, ListChecks, Search, Users } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, SearchBar } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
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

/**
 * The "My contacts except…" contact picker.
 *  - Status privacy (`?kind=except|only`): Hide status from… / Share status with…; ✓ saves the list and
 *    makes it your status audience. Both lists are kept, so switching never loses one.
 *  - Settings › Privacy (`?setting=lastSeen|avatar|about|groups`): who's excluded from that setting;
 *    ✓ saves the list and switches the setting to "My contacts except…".
 */
export default function StatusAudiencePick() {
  const params = useLocalSearchParams<{ kind?: string; setting?: string }>();
  const setting = SETTINGS.includes(params.setting as ListKey) ? (params.setting as ListKey) : null;
  const kind: Kind = !setting && params.kind === 'only' ? 'only' : 'except';
  const hide = kind === 'except';
  const { state, getStatusAudience, setStatusAudience, toast } = useApp();
  const { book } = useContacts();
  const { ids: chatPeople } = usePeople('');
  const [picked, setPicked] = useState<UserId[] | null>(() => (setting ? privacy.get().choices.exceptions[setting] : null));
  /** the list as loaded: puts those people first without rows jumping while ticking */
  const [initial, setInitial] = useState<UserId[]>(() => (setting ? privacy.get().choices.exceptions[setting] : []));
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    if (setting) return () => { live = false; };
    void getStatusAudience().then((a) => {
      if (!live) return;
      const list = a?.[kind] ?? [];
      setPicked(list);
      setInitial(list);
    });
    return () => { live = false; };
  }, [getStatusAudience, kind, setting]);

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
    const t = q.trim().toLowerCase();
    const rowFor = new Map((book?.onPingUp ?? []).map((r) => [r.user.id, r]));
    const match = (p: Person) => {
      if (!t) return true;
      const r = rowFor.get(p.id);
      return r && query ? matchOnPingUp(r, query) : p.name.toLowerCase().includes(t);
    };
    const list = everyone.filter(match);
    const first = new Set(initial);
    const top = list.filter((p) => first.has(p.id));
    const rest = list.filter((p) => !first.has(p.id));
    if (hide || t) return [{ key: 'top', title: '', data: top }, { key: 'all', title: t ? 'Contacts' : '', data: rest }].filter((s) => s.data.length);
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
      { key: 'freq', title: 'Frequently contacted', data: freq },
      { key: 'all', title: 'Contacts', data: rest.filter((p) => !freqIds.has(p.id)) },
    ].filter((s) => s.data.length);
  }, [everyone, q, initial, hide, state.chats, book]);

  const count = picked?.length ?? 0;
  const toggle = (id: UserId) => setPicked((p) => (p ? (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]) : p));
  const allOn = everyone.length > 0 && count >= everyone.length;
  const selectAll = () => setPicked(allOn ? [] : everyone.map((p) => p.id));

  const save = async () => {
    if (!picked || saving) return;
    if (setting) {
      setSaving(true);
      const ok = await privacy.save({ [setting]: 'except', exceptions: { [setting]: picked } });
      setSaving(false);
      if (!ok) return toast('Couldn’t save — check your connection and try again');
      toast(picked.length ? `${picked.length} contact${picked.length === 1 ? '' : 's'} excluded` : 'All your contacts are allowed');
      return router.back();
    }
    if (!hide && !picked.length) return toast('Pick at least one contact to share your status with');
    setSaving(true);
    const r = await setStatusAudience({ audience: kind, [kind]: picked });
    setSaving(false);
    if (!r) return;
    toast(hide ? (picked.length ? `Your status is hidden from ${picked.length} contact${picked.length === 1 ? '' : 's'}` : 'Your contacts can see your status') : `Your status is shared with ${picked.length} contact${picked.length === 1 ? '' : 's'} only`);
    router.back();
  };

  const tick = hide ? colors.danger : colors.accent;
  return (
    <Screen>
      <Header
        title={setting ? PAGES[setting].pickerTitle : hide ? 'Hide status from…' : 'Share status with…'}
        subtitle={picked === null ? undefined : hide ? `${count} contact${count === 1 ? '' : 's'} excluded` : `${count} contact${count === 1 ? '' : 's'} selected`}
        right={
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={Search} label="Search contacts" onPress={() => { setSearching((v) => !v); setQ(''); }} />
            <IconButton icon={ListChecks} label={allOn ? 'Clear all' : 'Select all'} onPress={selectAll} color={allOn ? colors.accentText : undefined} />
          </View>
        }
      />
      {searching ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <SearchBar placeholder="Search name, number or @username" value={q} onChangeText={setQ} autoFocus />
        </View>
      ) : null}

      {picked === null ? (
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
          ListEmptyComponent={<EmptyState icon={Users} title={q.trim() ? `No results for “${q.trim()}”` : 'No contacts yet'} sub={q.trim() ? undefined : 'Contacts on PingUp show up here.'} />}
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
        <Pressable onPress={() => void save()} disabled={picked === null || saving} accessibilityRole="button" accessibilityLabel="Save"
          style={({ pressed }) => ({ marginBottom: 24, width: 60, height: 60, borderRadius: 18, backgroundColor: pressed ? colors.accentTint : colors.accent, alignItems: 'center', justifyContent: 'center', elevation: 8, opacity: picked === null ? 0.5 : 1 })}>
          {saving ? <ActivityIndicator color={colors.white} /> : <Check size={27} color={colors.white} strokeWidth={2.6} />}
        </Pressable>
        <BottomInset />
      </View>
    </Screen>
  );
}
