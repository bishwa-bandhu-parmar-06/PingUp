import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, FlatList, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Checkbox, EmptyState, Fab } from '@/components/Controls';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { firstName, getPerson } from '@/data/people';
import { groupDraft, MAX_GROUP_MEMBERS, useGroupDraft } from '@/lib/groupDraft';
import { nav } from '@/lib/nav';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts, rgba } from '@/theme';
import { defaultToSeconds } from '@/lib/disappearing';
import { compareText, t } from '@/i18n';

type Row = { kind: 'label'; key: string; text: string } | { kind: 'person'; key: string; id: string };

/** WhatsApp "New group" step 1 — pick members: search field, chips of who's picked (tap ✕ to drop), "Frequently
 *  contacted", then "Contacts on PingUp", round checkboxes, → to continue. */
export default function PickGroupMembers() {
  const params = useLocalSearchParams<{ add?: string; similar?: string }>();
  const addTo = (params.add ? safeId(params.add) : '') ?? '';
  const { state, toast, groupAction } = useApp();
  const group = addTo ? state.chats.find((c) => c.id === addTo) : undefined;
  const draft = useGroupDraft();
  const [extra, setExtra] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  // a fresh draft for a new group; "Create a similar group" starts with that group's members
  useEffect(() => {
    if (addTo) return;
    const src = params.similar ? state.chats.find((c) => c.id === safeId(params.similar!)) : undefined;
    groupDraft.reset(src ? src.memberIds.filter((m) => m !== 'me') : [], defaultToSeconds(state.disappearing));
    // only when the screen opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = addTo ? extra : draft.members;
  const setSelected = (next: string[]) => (addTo ? setExtra(next) : groupDraft.set({ members: next }));
  const already = useMemo(() => new Set(group?.memberIds ?? []), [group]);
  const room = MAX_GROUP_MEMBERS - 1 - (addTo ? (group?.memberIds.length ?? 1) - 1 : 0);
  const toggle = (id: string) => {
    if (already.has(id)) return toast(t('groups.alreadyAdded'));
    if (selected.includes(id)) return setSelected(selected.filter((x) => x !== id));
    if (selected.length >= room) return toast(t('groups.maxMembers', { max: MAX_GROUP_MEMBERS }));
    setSelected([...selected, id]);
  };

  const { book } = useContacts();
  const { ids: found } = usePeople(q);
  const term = q.trim().toLowerCase().replace(/^@/, '');
  const match = (id: string) => {
    if (!term) return true;
    const p = getPerson(id);
    return p.name.toLowerCase().includes(term) || (p.username ?? '').toLowerCase().includes(term);
  };
  const rows = useMemo<Row[]>(() => {
    const blocked = new Set(state.blocked);
    const ok = (id: string) => id !== 'me' && !blocked.has(id) && match(id);
    // the people I chat with most recently
    const frequent = state.chats
      .filter((c) => c.type === 'direct' && !c.isSelf && !c.left)
      .sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0))
      .map((c) => c.avatarId)
      .filter(ok)
      // while searching: every chat partner that matches (they may be in neither the phonebook nor the server's results)
      .slice(0, term ? undefined : 5);
    const contacts = [...new Set([...(book?.onPingUp ?? []).map((r) => r.user.id), ...found])]
      .filter((id) => ok(id) && !frequent.includes(id))
      .sort((a, b) => compareText(getPerson(a).name, getPerson(b).name));
    const out: Row[] = [];
    if (frequent.length) {
      out.push({ kind: 'label', key: 'l-f', text: term ? t('common.chats') : t('groups.frequentlyContacted') });
      frequent.forEach((id) => out.push({ kind: 'person', key: `f-${id}`, id }));
    }
    if (contacts.length) {
      out.push({ kind: 'label', key: 'l-c', text: t('groups.contactsOnPingUp') });
      contacts.forEach((id) => out.push({ kind: 'person', key: `c-${id}`, id }));
    }
    return out;
    // match reads term
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.chats, state.blocked, book, found, term]);

  // hardware back clears the search first
  useFocusEffect(useCallback(() => {
    if (!q) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setQ(''); return true; });
    return () => sub.remove();
  }, [q]));

  const next = () => {
    if (!selected.length) return toast(addTo ? t('groups.selectAtLeastOne') : t('groups.atLeastOneMust'));
    if (addTo) return setConfirm(true);
    nav.push('/new-group');
  };
  const add = async () => {
    setConfirm(false);
    if (busy || !group) return;
    setBusy(true);
    const r = await groupAction((l) => l.addGroupMembers(group.id, selected), t('groups.couldntAddMembers'));
    setBusy(false);
    if (!r) return;
    if (r.skipped) toast(t('groups.skipped', { count: r.skipped }));
    if (r.needsInvite) toast(t('groups.needsInvite', { count: r.needsInvite }));
    nav.back();
  };

  return (
    <Screen>
      <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6 }}>
        <View style={{ height: 50, borderRadius: 25, backgroundColor: colors.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 6 }}>
          <Pressable onPress={() => nav.back()} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('common.back')} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
            <ArrowLeft size={22} color={colors.text} />
          </Pressable>
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={t('groups.pickPlaceholder')}
            placeholderTextColor={colors.textTertiary}
            style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15.5 }}
            accessibilityLabel={t('misc.searchContacts')}
            autoCorrect={false}
          />
          {q ? (
            <Pressable accessibilityRole="button" onPress={() => setQ('')} hitSlop={8} accessibilityLabel={t('misc.clearSearch')} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
              <X size={18} color={colors.textSecondary} />
            </Pressable>
          ) : null}
        </View>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 12, paddingTop: 6 }}>
          {addTo ? t('groups.addMembersCount', { count: selected.length }) : t('groups.newGroupCount', { count: selected.length, max: MAX_GROUP_MEMBERS - 1 })}
        </AppText>
      </View>

      {selected.length ? (
        <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 14, gap: 12, paddingVertical: 10 }}>
            {selected.map((id) => (
              <Pressable accessibilityRole="button" key={id} onPress={() => toggle(id)} style={{ width: 64, alignItems: 'center', gap: 4 }} accessibilityLabel={t('groups.removeName', { name: firstName(id) })}>
                <View>
                  <Avatar id={id} size={54} />
                  <View style={{ position: 'absolute', right: -2, bottom: -2, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.textTertiary, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: colors.bg }}>
                    <X size={12} color={colors.bg} strokeWidth={3} />
                  </View>
                </View>
                <AppText variant="caption" numberOfLines={1}>{firstName(id)}</AppText>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: 120, flexGrow: 1 }}
        ListEmptyComponent={<EmptyState title={term ? t('misc.noResultsFor', { q: q.trim() }) : t('groups.noContactsYet')} sub={term ? undefined : t('groups.syncOrSearch')} />}
        renderItem={({ item }) => {
          if (item.kind === 'label') return <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 6, fontSize: 14 }}>{item.text}</AppText>;
          const p = getPerson(item.id);
          const isIn = already.has(item.id);
          const on = isIn || selected.includes(item.id);
          return (
            <Pressable onPress={() => toggle(item.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: isIn }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, opacity: isIn ? 0.55 : 1, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}>
              <Avatar id={item.id} size={48} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} numberOfLines={1}>{p.name}</AppText>
                {isIn ? (
                  <AppText variant="caption" color={colors.textSecondary}>{t('groups.alreadyAdded')}</AppText>
                ) : p.about ? (
                  <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{p.about}</AppText>
                ) : null}
              </View>
              <Checkbox label={p.name} round value={on} onChange={() => toggle(item.id)} />
            </Pressable>
          );
        }}
      />
      <View style={{ position: 'absolute', right: 20, bottom: 0 }}>
        <Fab icon={addTo ? Check : ArrowRight} label={addTo ? t('groups.addMembers') : t('common.next')} onPress={next} />
        <BottomInset extra={20} />
      </View>
      <ConfirmDialog
        visible={confirm}
        title={selected.length === 1 ? t('groups.addOneTo', { name: getPerson(selected[0]).name, group: group?.title ?? t('groups.theGroup') }) : t('groups.addManyTo', { count: selected.length, group: group?.title ?? t('groups.theGroup') })}
        confirmLabel={t('common.add')}
        destructive={false}
        onCancel={() => setConfirm(false)}
        onConfirm={() => void add()}
      />
    </Screen>
  );
}
