import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, BackHandler, FlatList, Linking, Pressable, Share, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft, Ban, BookUser, CircleHelp, EllipsisVertical, RefreshCw, Search, Settings as SettingsIcon, Share2,
  QrCode, User, UserCog, UserPlus, Users, Phone, Video, type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button, EmptyState, SearchBar, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { useContactsAccess } from '@/components/ContactsAccess';
import { PopupMenu, type MenuItem } from '@/components/Sheets';
import { getPerson, peopleVersion, subscribePeople } from '@/data/people';
import type { UserId } from '@/data/types';
import { makeQuery, numberLookupTarget, searchBook, type InviteRow, type OnPingUpRow } from '@/lib/contactSearch';
import { inviteText } from '@/lib/contactSync';
import { contactsStore } from '@/lib/contactsStore';
import { prettyE164 } from '@/lib/phone';
import { openContactsApp } from '@/lib/phoneContactsApp';
import { useContacts } from '@/lib/useContacts';
import { useNumberLookup } from '@/lib/useNumberLookup';
import { usePeople } from '@/lib/usePeople';
import { startCall } from '@/lib/calls';
import { nav } from '@/lib/nav';
import { isOffline, OFFLINE_MESSAGE, requireOnline } from '@/lib/connectivity';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** Opening this screen refreshes contacts quietly when the last sync is older than this. */
const OPEN_REFRESH_MS = 10 * 60 * 1000;
const AVATAR = 46;

type Row =
  | { kind: 'self'; key: string }
  | { kind: 'action'; key: string; label: string; icon: LucideIcon; onPress: () => void; trailing?: { icon: LucideIcon; label: string; onPress: () => void } }
  | { kind: 'banner'; key: string; mode: 'ask' | 'settings' | 'syncing' | 'off' }
  | { kind: 'label'; key: string; text: string }
  | { kind: 'contact'; key: string; row: OnPingUpRow }
  | { kind: 'person'; key: string; id: UserId; number?: string }
  | { kind: 'invite'; key: string; row: InviteRow }
  | { kind: 'lookup'; key: string; text: string; busy?: boolean };

const pressBg = ({ pressed }: { pressed: boolean }) => ({ backgroundColor: pressed ? 'rgba(255,255,255,0.03)' : 'transparent' });
const rowStyle = { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 9 } as const;

/** Round silhouette: soft accent tint for PingUp people without a photo, neutral grey for invite rows. */
function Silhouette({ neutral }: { neutral?: boolean }) {
  return (
    <View style={{ width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, backgroundColor: neutral ? colors.raised : colors.accentTint, alignItems: 'center', justifyContent: 'center' }}>
      <User size={22} color={neutral ? colors.textSecondary : colors.accentText} fill={neutral ? colors.textSecondary : colors.accentText} strokeWidth={1.5} />
    </View>
  );
}

/** Their profile photo when they have one (and let me see it), else the tinted silhouette. */
function PersonAvatar({ id }: { id: UserId }) {
  useSyncExternalStore(subscribePeople, peopleVersion);
  return getPerson(id).avatarUrl ? <Avatar id={id} size={AVATAR} /> : <Silhouette />;
}

/** Name over About; the second line is left out when there's nothing to show. */
function NameLines({ name, sub, blocked }: { name: string; sub?: string | null; blocked?: boolean }) {
  const line = blocked ? 'Blocked' : sub?.trim();
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5, flexShrink: 1 }} numberOfLines={1}>{name}</AppText>
        {blocked ? <Ban size={13} color={colors.danger} accessibilityLabel="Blocked" /> : null}
      </View>
      {line ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{line}</AppText> : null}
    </View>
  );
}

/**
 * "Select contact" (Chats FAB) — WhatsApp's contact picker in PingUp colours: quick actions, "Contacts on
 * PingUp" (me first, then my phonebook as I saved it), "Invite to PingUp", and instant search that also
 * checks one typed phone number with the server. `?mode=call` (Calls FAB) adds voice / video buttons.
 */
export default function NewChat() {
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const callMode = mode === 'call';
  const { state, openChatWith, openSelfChat, toast } = useApp();
  const contacts = useContacts();
  const { book, syncing, permission, enabled, check, refresh } = contacts;
  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState('');
  const term = q.trim();
  const numberish = !!makeQuery(term)?.digits;
  // a typed number goes to the (privacy-safe) single-number lookup below, never to the name search URL
  const { ids: people, searching } = usePeople(numberish ? '' : q);
  const lookupTarget = useMemo(() => numberLookupTarget(term, book), [term, book]);
  const lookup = useNumberLookup(lookupTarget);
  const [opening, setOpening] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const live = state.live;

  const access = useContactsAccess({ onDeclined: () => toast('No problem — you can still find people by name, @username or mobile number') });

  // on open: know the permission; if allowed and the copy is old, refresh quietly
  useEffect(() => {
    if (!live || !enabled) return;
    void check().then((p) => {
      const s = contactsStore.get();
      if (p === 'granted' && !s.syncing && (!s.syncedAt || Date.now() - s.syncedAt > OPEN_REFRESH_MS)) void refresh().catch(() => {});
    });
  }, [live, enabled, check, refresh]);

  // hardware back closes the search first, like WhatsApp
  useEffect(() => {
    if (!searchOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSearchOpen(false); setQ(''); return true; });
    return () => sub.remove();
  }, [searchOpen]);
  const closeSearch = () => { setSearchOpen(false); setQ(''); };

  const runSync = async (announce: boolean) => {
    try {
      const r = await refresh();
      if (announce) toast(r.onPingUp.length ? `${r.onPingUp.length} of your contacts ${r.onPingUp.length === 1 ? 'is' : 'are'} on PingUp` : 'None of your contacts are on PingUp yet — invite them!');
    } catch {
      toast(isOffline() ? OFFLINE_MESSAGE : 'Couldn’t refresh contacts — try again');
    }
  };
  /** Play Store / DPDP: explain first, ask the OS only after the user agrees; blocked → Settings. */
  const startSync = async () => {
    if (!live) return toast('Contacts need the PingUp server');
    if (!enabled) return nav.push('/contact-settings');
    if (syncing) return;
    // permission first (works offline), the server match only when connected
    if (await access.request()) { if (requireOnline()) void runSync(true); }
  };

  const open = async (id: string) => {
    if (opening) return; // one tap → one chat
    setOpening(true);
    const chatId = await openChatWith(id);
    if (chatId) nav.replace({ pathname: '/chat/[id]', params: { id: chatId } });
    else setOpening(false);
  };
  const openSelf = async () => {
    if (opening) return;
    setOpening(true);
    const chatId = await openSelfChat();
    if (chatId) nav.replace({ pathname: '/chat/[id]', params: { id: chatId } });
    else setOpening(false);
  };
  /** WhatsApp: Invite → the SMS app with the message ready; no SMS app → the share sheet. */
  const invite = (r: InviteRow) => {
    const url = `sms:${r.number}?body=${encodeURIComponent(inviteText(r.contactName))}`;
    void Linking.openURL(url).catch(() => Share.share({ message: inviteText(r.contactName) }).catch(() => {}));
  };
  /** PingUp's own New contact form (Save to: Google / Samsung / SIM / this phone), not the Contacts app */
  const newContact = (phone?: string) => nav.push({ pathname: '/new-contact', params: phone ? { phone } : {} });

  const menu: MenuItem[] = [
    { label: 'Contact settings', icon: UserCog, onPress: () => nav.push('/contact-settings') },
    { label: 'Invite a friend', icon: Share2, onPress: () => void Share.share({ message: inviteText('') }).catch(() => {}) },
    { label: 'Contacts', icon: BookUser, onPress: () => void openContactsApp().then((ok) => { if (!ok) toast('No contacts app found'); }) },
    { label: 'Refresh', icon: RefreshCw, onPress: () => void startSync() },
    { label: 'Help', icon: CircleHelp, onPress: () => nav.push('/help') },
  ];

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const found = searchBook(book, term);
    const inContacts = new Set((book?.onPingUp ?? []).map((r) => r.user.id));
    const others = people.filter((id) => !inContacts.has(id));
    const q0 = makeQuery(term);
    const meHit = !q0 || `${state.profile.name} you`.toLowerCase().includes(q0.text) || lookup?.state === 'self';

    if (!term) {
      out.push({ kind: 'action', key: 'a-group', label: 'New group', icon: Users, onPress: () => nav.replace('/create-group') });
      out.push({ kind: 'action', key: 'a-contact', label: 'New contact', icon: UserPlus, onPress: () => void newContact(),
        // WhatsApp: the QR icon on New contact opens the scanner; a scanned PingUp code opens that chat
        trailing: { icon: QrCode, label: 'Scan a PingUp QR code', onPress: () => nav.replace({ pathname: '/profile-qr', params: { tab: 'scan' } }) } });
      if (live && !enabled) out.push({ kind: 'banner', key: 'b-off', mode: 'off' });
      else if (live && syncing && !book) out.push({ kind: 'banner', key: 'b-sync', mode: 'syncing' });
      else if (live && permission === 'denied') out.push({ kind: 'banner', key: 'b-settings', mode: 'settings' });
      else if (live && permission !== 'granted') out.push({ kind: 'banner', key: 'b-ask', mode: 'ask' });
    }

    if (meHit || found.onPingUp.length) {
      out.push({ kind: 'label', key: 'l-contacts', text: 'Contacts on PingUp' });
      if (meHit) out.push({ kind: 'self', key: 'self' });
      found.onPingUp.forEach((r) => out.push({ kind: 'contact', key: `c-${r.user.id}`, row: r }));
    }
    if (lookup && lookup.state !== 'self') {
      if (lookup.state === 'found' && !inContacts.has(lookup.userId)) {
        out.push({ kind: 'label', key: 'l-number', text: 'On PingUp' });
        out.push({ kind: 'person', key: `n-${lookup.userId}`, id: lookup.userId, number: lookup.number });
      } else if (lookup.state === 'searching') {
        out.push({ kind: 'lookup', key: 'n-busy', text: `Checking ${prettyE164(lookup.number)}…`, busy: true });
      } else if (lookup.state === 'error') {
        out.push({ kind: 'lookup', key: 'n-err', text: lookup.message });
      }
    }
    if (others.length) {
      out.push({ kind: 'label', key: 'l-others', text: term ? 'Others on PingUp' : book ? 'Other people you chat with' : 'People you chat with' });
      others.forEach((id) => out.push({ kind: 'person', key: `p-${id}`, id }));
    }
    const typedInvite = lookup?.state === 'invite' ? [{ contactName: prettyE164(lookup.number), number: lookup.number }] : [];
    if (found.invite.length || typedInvite.length) {
      out.push({ kind: 'label', key: 'l-invite', text: 'Invite to PingUp' });
      [...typedInvite, ...found.invite].forEach((r) => out.push({ kind: 'invite', key: `i-${r.number}`, row: r }));
    }
    return out;
  }, [book, term, people, live, permission, syncing, enabled, lookup, state.profile.name]);

  const total = book ? book.onPingUp.length + book.invite.length : null;
  const subtitle = total !== null ? `${total} contact${total === 1 ? '' : 's'}` : live ? 'Search anyone on PingUp' : `${people.length} contacts`;
  const hasResults = rows.some((r) => r.kind !== 'label');

  const callButtons = (id: UserId, name: string, blocked: boolean) =>
    callMode ? (
      <>
        <IconButton icon={Phone} label={`Voice call ${name}`} size={19} color={colors.textSecondary} onPress={() => (blocked ? toast('Unblock to call') : startCall(id, 'voice'))} />
        <IconButton icon={Video} label={`Video call ${name}`} size={19} color={colors.textSecondary} onPress={() => (blocked ? toast('Unblock to call') : startCall(id, 'video'))} />
      </>
    ) : null;

  return (
    <Screen>
      {searchOpen ? (
        <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', paddingLeft: 6, paddingRight: 12, gap: 4, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <IconButton icon={ArrowLeft} label="Close search" onPress={closeSearch} />
          <View style={{ flex: 1 }}>
            <SearchBar placeholder="Search name or number…" value={q} onChangeText={setQ} autoFocus />
          </View>
        </View>
      ) : (
        <Header
          title="Select contact"
          subtitle={subtitle}
          right={
            <>
              <IconButton icon={Search} label="Search contacts" onPress={() => setSearchOpen(true)} />
              <IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenuOpen(true)} />
            </>
          }
        />
      )}
      <FlatList
        contentContainerStyle={{ flexGrow: 1, paddingTop: 6 }}
        data={hasResults ? rows : []}
        keyExtractor={(r) => r.key}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={20}
        ListEmptyComponent={
          searching ? <EmptyState title="Searching…" />
            : <EmptyState title={`No results for “${term}”`} sub="Try a saved name, mobile number or @username." />
        }
        renderItem={({ item }) => {
          switch (item.kind) {
            case 'self':
              return (
                <Pressable onPress={() => void openSelf()} accessibilityRole="button" accessibilityLabel="Message yourself" style={(s) => [rowStyle, pressBg(s)]}>
                  {state.profile.avatarUrl ? <Avatar id="me" size={AVATAR} /> : <Silhouette />}
                  <NameLines name={`${state.profile.name} (You)`} sub="Message yourself" />
                </Pressable>
              );
            case 'action': {
              const Icon = item.icon;
              return (
                <Pressable onPress={item.onPress} accessibilityRole="button" accessibilityLabel={item.label} style={(s) => [rowStyle, { paddingVertical: 11 }, pressBg(s)]}>
                  <View style={{ width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon size={21} color={colors.white} />
                  </View>
                  <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 16 }}>{item.label}</AppText>
                  {item.trailing ? (
                    <Pressable onPress={item.trailing.onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={item.trailing.label}
                      style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.raised : 'transparent' })}>
                      <item.trailing.icon size={22} color={colors.textSecondary} />
                    </Pressable>
                  ) : null}
                </Pressable>
              );
            }
            case 'banner':
              if (item.mode === 'syncing')
                return (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 14 }}>
                    <ActivityIndicator color={colors.accentText} />
                    <AppText color={colors.textSecondary}>Finding your friends on PingUp…</AppText>
                  </View>
                );
              return (
                <View style={{ margin: 16, padding: 16, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, gap: 10 }}>
                  <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                    <BookUser size={22} color={colors.accentText} />
                    <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15 }}>
                      {item.mode === 'off' ? 'PingUp contacts is off' : item.mode === 'settings' ? 'Contacts access is off' : 'Find your friends on PingUp'}
                    </AppText>
                  </View>
                  <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>
                    {item.mode === 'off'
                      ? 'Turn it on in Contact settings to see which of your phone contacts use PingUp.'
                      : item.mode === 'settings'
                      ? 'To see which of your contacts use PingUp, allow Contacts in Settings › Permissions.'
                      : 'Allow access to your contacts to see who’s on PingUp and invite the rest.'}
                  </AppText>
                  <Button
                    title={item.mode === 'off' ? 'Contact settings' : item.mode === 'settings' ? 'Open settings' : 'Allow contacts'}
                    icon={item.mode === 'settings' ? SettingsIcon : undefined}
                    onPress={() => (item.mode === 'off' ? nav.push('/contact-settings') : item.mode === 'settings' ? contacts.openSettings() : void startSync())}
                  />
                </View>
              );
            case 'label':
              return <SectionLabel>{item.text}</SectionLabel>;
            case 'contact': {
              const { user, contactName } = item.row;
              const name = contactName.trim() || user.name;
              const blocked = state.blocked.includes(user.id);
              return (
                <Pressable onPress={() => void open(user.id)} accessibilityRole="button" accessibilityLabel={`Chat with ${name}${blocked ? ', blocked' : ''}`} style={(s) => [rowStyle, pressBg(s)]}>
                  <PersonAvatar id={user.id} />
                  <NameLines name={name} sub={user.about} blocked={blocked} />
                  {callButtons(user.id, name, blocked)}
                </Pressable>
              );
            }
            case 'person': {
              const p = getPerson(item.id);
              const blocked = state.blocked.includes(item.id);
              return (
                <Pressable onPress={() => void open(item.id)} accessibilityRole="button" accessibilityLabel={`Chat with ${p.name}${blocked ? ', blocked' : ''}`} style={(s) => [rowStyle, pressBg(s)]}>
                  <PersonAvatar id={item.id} />
                  <NameLines name={p.name} sub={p.about || (item.number ? prettyE164(item.number) : p.username ? `@${p.username}` : '')} blocked={blocked} />
                  {callButtons(item.id, p.name, blocked)}
                </Pressable>
              );
            }
            case 'lookup':
              return (
                <View style={[rowStyle, { paddingVertical: 14 }]}>
                  {item.busy ? <ActivityIndicator color={colors.accentText} /> : null}
                  <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1 }}>{item.text}</AppText>
                </View>
              );
            case 'invite': {
              const r = item.row;
              const pretty = prettyE164(r.number);
              return (
                <View style={rowStyle}>
                  <Silhouette neutral />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1} ellipsizeMode="tail">{r.contactName}</AppText>
                    {r.contactName !== pretty ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{pretty}</AppText> : null}
                  </View>
                  <Pressable onPress={() => invite(r)} accessibilityRole="button" accessibilityLabel={`Invite ${r.contactName} to PingUp`} hitSlop={10}
                    style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 6, opacity: pressed ? 0.6 : 1 })}>
                    <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.accentText}>Invite</AppText>
                  </Pressable>
                </View>
              );
            }
          }
        }}
        ListFooterComponent={<BottomInset extra={16} />}
      />

      <PopupMenu visible={menuOpen} onClose={() => setMenuOpen(false)} items={menu} />

      {access.sheets}
    </Screen>
  );
}
