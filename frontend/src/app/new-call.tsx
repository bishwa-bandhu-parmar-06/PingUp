import React, { useMemo, useRef, useState } from 'react';
import { FlatList, LayoutAnimation, Pressable, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, CalendarDays, Check, Grid3x3, Keyboard as KeyboardIcon, Link as LinkIcon, Phone, QrCode, UserPlus, Video, X,
  type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { IconButton } from '@/components/IconButton';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import type { UserId } from '@/data/types';
import { isGroupId, startGroupCall } from '@/lib/calls';
import { requireOnline } from '@/lib/connectivity';
import { makeQuery, numberLookupTarget, searchBook } from '@/lib/contactSearch';
import { groupCall, MAX_CALL_PEOPLE, useGroupCall } from '@/lib/groupCall';
import { roomLeft, roomPeople } from '@/lib/rtc/groupCallCore';
import { nav } from '@/lib/nav';
import { prettyE164 } from '@/lib/phone';
import { useContacts } from '@/lib/useContacts';
import { useNumberLookup } from '@/lib/useNumberLookup';
import { usePeople } from '@/lib/usePeople';
import { LIMITS } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts, radii } from '@/theme';

type Row =
  | { kind: 'action'; key: string; label: string; icon: LucideIcon; onPress?: () => void; trailing?: { icon: LucideIcon; label: string; onPress: () => void } }
  | { kind: 'label'; key: string; text: string }
  | { kind: 'person'; key: string; id: UserId; name: string; sub?: string }
  | { kind: 'note'; key: string; text: string };

/** How many people "Frequently contacted" shows. */
const FREQUENT = 5;
const AVATAR = 46;

/** Chips appearing / leaving and the bar swapping in slide instead of jumping. */
const animate = () => LayoutAnimation.configureNext(LayoutAnimation.create(180, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity));

/** Round outlined call button in the selection bar. */
function RoundCall({ icon: Icon, label, onPress, disabled }: { icon: LucideIcon; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled, busy: !!disabled }} hitSlop={4}
      style={({ pressed }) => ({ width: 52, height: 52, borderRadius: 26, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: pressed ? colors.accentTint : colors.surface, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.5 : 1 })}>
      <Icon size={22} color={colors.accentText} />
    </Pressable>
  );
}

/** Calls → New call: search or keypad, call links, scheduling, and contacts to pick from. */
export default function NewCall() {
  const { add, group } = useLocalSearchParams<{ add?: string; group?: string }>();
  const adding = add === '1';
  const { state, toast } = useApp();
  /** calling a group too big to ring everyone: pick from its members */
  const groupChat = group ? state.chats.find((c) => c.id === group && c.type === 'group') : undefined;
  const { room } = useGroupCall();
  const insets = useSafeAreaInsets();
  const { book } = useContacts();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<UserId[]>([]);
  const [dialpad, setDialpad] = useState(false);
  const input = useRef<TextInputInstance>(null);
  const term = q.trim();
  const numberish = !!makeQuery(term)?.digits;
  const { ids: people } = usePeople(numberish ? '' : q);
  const lookup = useNumberLookup(useMemo(() => numberLookupTarget(term, book), [term, book]));

  // people knocking take a place too (the server counts them)
  const inCall = new Set(adding && room ? roomPeople(room) : []);
  const max = adding && room ? roomLeft(room, MAX_CALL_PEOPLE) : MAX_CALL_PEOPLE - 1;
  /** Add is under way: a second tap neither rings twice nor goes back twice */
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  /** the name I saved them under, else their PingUp name */
  const savedName = useMemo(() => new Map((book?.onPingUp ?? []).map((r) => [r.user.id, r.contactName.trim() || r.user.name])), [book]);
  const nameOf = (id: UserId) => savedName.get(id) ?? getPerson(id).name;
  const firstOf = (id: UserId) => nameOf(id).split(' ')[0];

  /** keypad ⇄ keyboard: Android swaps the keyboard itself when keyboardType changes; we only make sure
   *  the box has focus (e.g. after "Call a number", or once the keyboard was dismissed by scrolling) */
  const setPad = (on: boolean) => {
    setDialpad(on);
    requestAnimationFrame(() => input.current?.focus());
  };

  const toggle = (id: UserId) => {
    if (state.blocked.includes(id)) return toast(t('calls.unblockToCall', { name: firstOf(id) }));
    if (inCall.has(id)) return toast(t('calls.alreadyInCall', { name: firstOf(id) }));
    if (!picked.includes(id) && picked.length >= max) {
      return toast(max ? t('calls.youCanAdd', { count: max }) : t('calls.callsMax', { max: MAX_CALL_PEOPLE }));
    }
    animate();
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  };

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    if (!term && !adding && !groupChat && !picked.length) {
      out.push({ kind: 'action', key: 'a-link', label: t('calls.newCallLink'), icon: LinkIcon, onPress: () => nav.push('/call-link') });
      out.push({ kind: 'action', key: 'a-number', label: t('calls.callNumber'), icon: Grid3x3, onPress: () => nav.push('/keypad') });
      out.push({ kind: 'action', key: 'a-contact', label: t('calls.newContact'), icon: UserPlus, onPress: () => nav.push('/new-contact'),
        trailing: { icon: QrCode, label: t('calls.shareQr'), onPress: () => nav.push('/profile-qr') } });
      out.push({ kind: 'action', key: 'a-schedule', label: t('calls.scheduleCall'), icon: CalendarDays, onPress: () => nav.push('/schedule-call') });
    }
    const seen = new Set<string>();
    const push = (id: UserId, sub?: string) => {
      if (seen.has(id) || id === 'me' || isGroupId(id)) return false;
      seen.add(id);
      out.push({ kind: 'person', key: `p-${id}`, id, name: nameOf(id), sub });
      return true;
    };
    if (groupChat) {
      const low = term.toLowerCase();
      const ids = groupChat.memberIds.filter((id) => id !== 'me' && nameOf(id).toLowerCase().includes(low));
      out.push({ kind: 'label', key: 'l-group', text: groupChat.title });
      ids.sort((a, b) => nameOf(a).localeCompare(nameOf(b))).forEach((id) => push(id));
      if (!ids.length) out.push({ kind: 'note', key: 'n-none', text: t('calls.noResults', { q: term }) });
      return out;
    }
    if (!term) {
      // the people I call most, topped up with my most recent 1:1 chats
      const counts = new Map<string, number>();
      state.callLogs.forEach((c) => { if (!c.isGroup && !isGroupId(c.personId)) counts.set(c.personId, (counts.get(c.personId) ?? 0) + 1); });
      const freq = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
      for (const c of state.chats) if (freq.length < FREQUENT * 2 && c.type === 'direct' && !c.isSelf && !c.archived && !freq.includes(c.avatarId)) freq.push(c.avatarId);
      const top = freq.filter((id) => id !== 'me' && !state.blocked.includes(id)).slice(0, FREQUENT);
      if (top.length) {
        out.push({ kind: 'label', key: 'l-freq', text: t('calls.frequent') });
        top.forEach((id) => push(id));
      }
    }
    const found = searchBook(book, term);
    const contactRows = found.onPingUp.filter((r) => !seen.has(r.user.id)).sort((a, b) => (a.contactName || a.user.name).localeCompare(b.contactName || b.user.name));
    const inBook = new Set(found.onPingUp.map((r) => r.user.id));
    const others = people.filter((id) => !seen.has(id) && !inBook.has(id));
    if (contactRows.length) {
      out.push({ kind: 'label', key: 'l-all', text: t('calls.onPingUp') });
      contactRows.forEach((r) => push(r.user.id));
    }
    if (others.length) {
      out.push({ kind: 'label', key: 'l-others', text: book ? t('calls.othersOnPingUp') : t('calls.peopleYouChat') });
      others.forEach((id) => push(id));
    }
    if (lookup?.state === 'found') push(lookup.userId, prettyE164(lookup.number));
    else if (lookup?.state === 'searching') out.push({ kind: 'note', key: 'n-busy', text: t('calls.checking', { number: prettyE164(lookup.number) }) });
    else if (lookup?.state === 'self') out.push({ kind: 'note', key: 'n-self', text: t('calls.ownNumber', { number: prettyE164(lookup.number) }) });
    else if (lookup?.state === 'error') out.push({ kind: 'note', key: 'n-err', text: lookup.message });
    else if (lookup?.state === 'invite') out.push({ kind: 'note', key: 'n-inv', text: t('calls.notOnPingUp', { number: prettyE164(lookup.number) }) });
    if (term && !out.some((r) => r.kind === 'person') && !lookup) out.push({ kind: 'note', key: 'n-none', text: t('calls.noResults', { q: term }) });
    return out;
    // nameOf only reads current values
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, adding, groupChat, picked.length, state.callLogs, state.chats, state.blocked, book, people, lookup, savedName]);

  const go = (media: 'voice' | 'video') => {
    if (!picked.length) return;
    // offline-first: the screen opened fine; only the call itself needs the internet — stay here if not
    if (!requireOnline()) return;
    if (adding) {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      void groupCall.add(picked, firstOf).then((ok) => {
        if (ok) { nav.back(); return; } // stays busy: this screen is closing
        busyRef.current = false;
        setBusy(false);
      });
      return;
    }
    if (groupChat) {
      void groupCall.start({ chatId: groupChat.id, userIds: picked, media }).then((ok) => { if (ok) router.replace('/call/group'); });
      return;
    }
    nav.back();
    startGroupCall(picked, media);
  };

  return (
    <Screen>
      {/* search: ← · input · keypad ⇄ keyboard (× clears) */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginHorizontal: 12, marginTop: 8, paddingLeft: 4, paddingRight: 4, height: 54, borderRadius: radii.pill, backgroundColor: colors.raised }}>
        <IconButton icon={ArrowLeft} label={t('common.back')} onPress={() => nav.back()} />
        <TextInput
          ref={input}
          value={q}
          onChangeText={setQ}
          autoFocus={!adding && !groupChat}
          keyboardType={dialpad ? 'phone-pad' : 'default'}
          autoCorrect={false}
          autoCapitalize="none"
          maxLength={LIMITS.search.max}
          placeholder={t('calls.searchPlaceholder')}
          placeholderTextColor={colors.textTertiary}
          selectionColor={colors.accentText}
          style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 0, paddingHorizontal: 4 }}
          accessibilityLabel={t('calls.searchToCall')}
          returnKeyType="search"
        />
        {q ? <IconButton icon={X} label={t('calls.clear')} onPress={() => setQ('')} /> : null}
        <IconButton icon={dialpad ? KeyboardIcon : Grid3x3} label={dialpad ? t('calls.useKeyboard') : t('calls.useKeypad')} onPress={() => setPad(!dialpad)} />
      </View>

      {/* 0 picked: the limit · 1+ picked: chips + round video / voice buttons */}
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
            <View style={{ flexDirection: 'row', gap: 12, paddingLeft: 8 }}>
              {adding ? (
                <RoundCall icon={UserPlus} label={t('calls.addToCall')} onPress={() => go('voice')} disabled={busy} />
              ) : (
                <>
                  <RoundCall icon={Video} label={t('calls.videoCall')} onPress={() => go('video')} />
                  <RoundCall icon={Phone} label={t('calls.voiceCall')} onPress={() => go('voice')} />
                </>
              )}
            </View>
          </View>
        ) : (
          <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', paddingVertical: 12 }}>
            {max ? t('calls.addUpTo', { count: max }) : t('calls.callFull')}
          </AppText>
        )}
      </View>

      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        renderItem={({ item }) => {
          if (item.kind === 'label') return <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6, fontFamily: fonts.medium }}>{item.text}</AppText>;
          if (item.kind === 'note') return <AppText color={colors.textSecondary} style={{ paddingHorizontal: 16, paddingVertical: 16 }}>{item.text}</AppText>;
          if (item.kind === 'action') {
            const Icon = item.icon;
            const T = item.trailing;
            return (
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 8 }}>
                <Pressable onPress={item.onPress ?? (() => setPad(true))} accessibilityRole="button" accessibilityLabel={item.label} style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: pressed ? colors.raised : 'transparent' })}>
                  <View style={{ width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon size={21} color={colors.white} />
                  </View>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }}>{item.label}</AppText>
                </Pressable>
                {T ? <IconButton icon={T.icon} label={T.label} onPress={T.onPress} /> : null}
              </View>
            );
          }
          const p = getPerson(item.id);
          const on = picked.includes(item.id);
          const already = inCall.has(item.id);
          const sub = already ? t('calls.alreadyIn') : item.sub ?? p.about;
          return (
            <Pressable
              onPress={() => toggle(item.id)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on, disabled: already }}
              accessibilityLabel={item.name}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 9, opacity: already ? 0.5 : 1, backgroundColor: pressed ? colors.raised : 'transparent' })}
            >
              <Avatar id={item.id} size={AVATAR} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} numberOfLines={1}>{item.name}</AppText>
                {sub ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{sub}</AppText> : null}
              </View>
              <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: on ? 0 : 2, borderColor: colors.textSecondary, backgroundColor: on ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {on ? <Check size={15} color={colors.white} strokeWidth={3} /> : null}
              </View>
            </Pressable>
          );
        }}
      />
    </Screen>
  );
}
