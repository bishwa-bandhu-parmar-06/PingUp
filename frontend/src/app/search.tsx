import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, UserRound } from 'lucide-react-native';
import { contactLabel, locationLabel } from '@/lib/shareCards';
import { FlatList, Image, Pressable, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';
import {
  ArrowLeft, BarChart3, FileText, Film, Image as ImageIcon, Link2, Mail, Mic, Sparkles, UserCheck, UserX, X,
  type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, SectionLabel } from '@/components/Controls';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import type { Chat, Message, UserId } from '@/data/types';
import { makeQuery, matchOnPingUp, snippet } from '@/lib/contactSearch';
import { chatFocus } from '@/lib/chatExtras';
import { chatLock, lockSession, useChatLock } from '@/lib/chatLock';
import { withoutLocked } from '@/lib/chatLockCore';
import {
  KINDS_FOR, SEARCH_FILTERS, filterMessages, firstLink, highlightParts, isMessageFilter, matchesFilter, searchableText,
  type MessageFilter, type SearchFilter,
} from '@/lib/globalSearch';
import { nav } from '@/lib/nav';
import { LIMITS } from '@/lib/validation';
import { nowMs } from '@/lib/time';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { formatStamp } from '@/services/api/mappers';
import { chatPreview, useApp } from '@/store/AppStore';
import { plainPreview } from '@/lib/textFormat';
import { filterChats, isUnread } from '@/store/reducer';
import { colors, fonts, radii, rgba } from '@/theme';
import { t } from '@/i18n';

/** Typing pauses this long before the phone's message database is searched. */
const DEBOUNCE_MS = 200;
const AVATAR = 48;

const PILL_ICON: Record<SearchFilter, LucideIcon> = {
  unread: Mail, photos: ImageIcon, videos: Film, links: Link2, gifs: Sparkles, audio: Mic,
  documents: FileText, polls: BarChart3, contacts: UserCheck, nonContacts: UserX,
};

type Item =
  | { kind: 'label'; key: string; text: string }
  | { kind: 'chat'; key: string; chat: Chat }
  | { kind: 'person'; key: string; id: UserId; name: string; sub: string }
  | { kind: 'message'; key: string; message: Message; chat: Chat };

const pressBg = ({ pressed }: { pressed: boolean }) => ({ backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' });
const rowStyle = { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 9 } as const;

/** `text` with every hit of `term` in the accent colour. */
function Hl({ text, term, color = colors.textSecondary, bold }: { text: string; term: string; color?: string; bold?: boolean }) {
  return (
    <>
      {highlightParts(text, term).map((p, i) =>
        p.hit ? <AppText key={i} color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{p.text}</AppText>
          : <AppText key={i} color={color} style={bold ? { fontFamily: fonts.semibold } : undefined}>{p.text}</AppText>,
      )}
    </>
  );
}

/** What a media / poll message is, for its result line. */
function kindLabel(m: Message): { icon?: LucideIcon; text: string } {
  const body = plainPreview(searchableText(m)).trim();
  switch (m.kind) {
    case 'image': return { icon: ImageIcon, text: m.caption?.trim() || t('common.photo') };
    case 'video': return { icon: m.media?.gif ? Sparkles : Film, text: m.caption?.trim() || (m.media?.gif ? 'GIF' : t('common.video')) };
    case 'voice': return { icon: Mic, text: t('common.voiceMessage') };
    case 'document': return { icon: m.media?.mimeType?.startsWith('audio/') ? Mic : FileText, text: m.media?.fileName || body || t('common.document') };
    case 'poll': return { icon: BarChart3, text: m.poll?.question || t('common.poll') };
    case 'contact': return { icon: UserRound, text: contactLabel(m.contact) };
    case 'location': return { icon: MapPin, text: locationLabel() };
    default: return { text: body };
  }
}

/** Chats › Search — WhatsApp's global search: filter pills, then chats, contacts, other people and messages as you
 *  type. Messages are searched only on this phone (SQLite) — end-to-end encrypted history never goes to the server. */
export default function Search() {
  const { state, security, openChatWith } = useApp();
  const { book } = useContacts();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<SearchFilter | null>(null);
  const inputRef = useRef<TextInputInstance>(null);
  const term = q.trim();
  // Chat lock: locked chats (and so their messages) never show in search…
  const { locked, hasSecret } = useChatLock();
  const [checked, setChecked] = useState<{ term: string; ok: boolean }>({ term: '', ok: false });
  const [submitted, setSubmitted] = useState('');
  /** What may go to the server's people search: never the secret code, nor a half-typed part of it. */
  const serverTerm = !hasSecret ? term : submitted === term && checked.term === term && !checked.ok ? term : '';
  const searchable = useMemo(() => withoutLocked(state.chats, locked), [state.chats, locked]);
  // …unless you type your exact secret code, which opens Locked chats (checked against its salted hash)
  useEffect(() => {
    if (!hasSecret) return;
    let cancelled = false;
    const h = setTimeout(() => {
      // (not code-shaped: answers false without hashing; limited per hour so search can't be used to guess)
      void chatLock.checkSecretFromSearch(term).then((ok) => {
        if (cancelled) return;
        setChecked({ term, ok });
        if (!ok) return;
        setQ('');
        lockSession.markUnlocked();
        nav.replace('/locked-chats');
      });
    }, 350);
    return () => { cancelled = true; clearTimeout(h); };
  }, [term, hasSecret]);
  const msgFilter: MessageFilter | null = isMessageFilter(filter) ? filter : null;
  const peopleFilter = filter && !msgFilter ? filter : null;

  // people on Vaanio beyond my chats (server name / @username search; never message content)
  const numberish = !!makeQuery(term)?.digits;
  const { ids: people, searching: peopleSearching } = usePeople(numberish ? '' : serverTerm);

  /* ---------- messages: from the phone's database ---------- */
  const [hits, setHits] = useState<{ sig: string; messages: Message[] }>({ sig: '', messages: [] });
  const wantMessages = !peopleFilter && (!!term || !!msgFilter);
  const sig = `${msgFilter ?? ''}|${term.toLowerCase()}`;
  const browse = security?.browse;
  const memory = state.messages;
  useEffect(() => {
    if (!wantMessages) return;
    let cancelled = false;
    const run = async (): Promise<Message[]> => {
      if (browse) {
        const rows = await browse({ term, kinds: msgFilter ? KINDS_FOR[msgFilter] : undefined, linksOnly: msgFilter === 'links', limit: 300 });
        return msgFilter ? rows.filter((m) => matchesFilter(m, msgFilter)) : rows;
      }
      return filterMessages(memory, { term, filter: msgFilter });
    };
    // a pill tap answers at once; typing waits for a short pause
    const h = setTimeout(() => {
      void run()
        .catch(() => filterMessages(memory, { term, filter: msgFilter }))
        .then((messages) => { if (!cancelled) setHits({ sig, messages }); });
    }, term ? DEBOUNCE_MS : 0);
    return () => { cancelled = true; clearTimeout(h); };
  }, [wantMessages, sig, term, msgFilter, browse, memory]);
  const messagesReady = !wantMessages || hits.sig === sig;

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    if (!term && !filter) return out;
    const byId = new Map(searchable.map((c) => [c.id, c]));
    const inBook = new Map((book?.onPingUp ?? []).map((r) => [r.user.id, r]));
    const query = makeQuery(term);
    const allChats = [...filterChats(searchable, { term }), ...filterChats(searchable, { term, archived: true })];
    const directWith = new Set(state.chats.filter((c) => c.type === 'direct').map((c) => c.avatarId));

    // Chats (Unread narrows them; Contacts / Non-contacts keep 1:1 chats on the right side)
    if (!msgFilter) {
      const chats = allChats.filter((c) => {
        if (peopleFilter === 'unread') return isUnread(c);
        if (peopleFilter === 'contacts') return c.type === 'direct' && inBook.has(c.avatarId);
        if (peopleFilter === 'nonContacts') return c.type === 'direct' && !c.isSelf && !inBook.has(c.avatarId);
        return true;
      });
      if (chats.length) {
        out.push({ kind: 'label', key: 'l-chats', text: t('common.chats') });
        chats.forEach((c) => out.push({ kind: 'chat', key: `c-${c.id}`, chat: c }));
      }
    }

    // Contacts: my phonebook on Vaanio I don't already have a chat with (all of it under the Contacts pill)
    if (!msgFilter && peopleFilter !== 'unread' && peopleFilter !== 'nonContacts') {
      const rows = (book?.onPingUp ?? []).filter((r) => (!query || matchOnPingUp(r, query)) && !directWith.has(r.user.id) && (term || peopleFilter === 'contacts'));
      if (rows.length) {
        out.push({ kind: 'label', key: 'l-contacts', text: t('contacts.contacts') });
        rows.forEach((r) => out.push({ kind: 'person', key: `p-${r.user.id}`, id: r.user.id, name: r.contactName.trim() || r.user.name, sub: r.user.about || r.number }));
      }
    }

    // Non-contacts: people on Vaanio who aren't in my phonebook and I have no chat with
    if (!msgFilter && term && peopleFilter !== 'unread' && peopleFilter !== 'contacts') {
      const others = people.filter((id) => !inBook.has(id) && !directWith.has(id));
      if (others.length) {
        out.push({ kind: 'label', key: 'l-others', text: peopleFilter === 'nonContacts' ? t('contacts.filterNonContacts') : t('contacts.othersOnPingUp') });
        others.forEach((id) => {
          const p = getPerson(id);
          out.push({ kind: 'person', key: `o-${id}`, id, name: p.name, sub: p.about || (p.username && p.username !== 'unknown' ? `@${p.username}` : '') });
        });
      }
    }

    // Messages / media / links / documents
    if (wantMessages && hits.sig === sig) {
      const rows = hits.messages.flatMap((m) => { const chat = byId.get(m.chatId); return chat ? [{ m, chat }] : []; });
      if (rows.length) {
        out.push({ kind: 'label', key: 'l-msgs', text: msgFilter ? SEARCH_FILTERS.find((f) => f.key === msgFilter)!.label : t('contacts.messages') });
        rows.forEach(({ m, chat }) => out.push({ kind: 'message', key: `m-${chat.id}-${m.id}`, message: m, chat }));
      }
    }
    return out;
  }, [term, filter, msgFilter, peopleFilter, state.chats, searchable, book, people, wantMessages, hits, sig]);

  const openChat = (c: Chat) => nav.push({ pathname: '/chat/[id]', params: { id: c.id } });
  const openPerson = (id: UserId) => void openChatWith(id).then((chatId) => { if (chatId) nav.push({ pathname: '/chat/[id]', params: { id: chatId } }); });
  const openMessage = (m: Message, c: Chat) => {
    chatFocus.request(c.id, m.id); // the chat scrolls there and flashes it (~2 s)
    openChat(c);
  };

  const busy = !messagesReady || (!!term && peopleSearching);
  const activeLabel = filter ? SEARCH_FILTERS.find((f) => f.key === filter)?.label : undefined;

  return (
    <Screen>
      {/* search bar: ← · [active pill] · input · clear */}
      <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 10 }}>
        <View style={{ height: 52, borderRadius: radii.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', paddingLeft: 4, paddingRight: 6, gap: 4 }}>
          <Pressable onPress={() => nav.back()} accessibilityRole="button" accessibilityLabel={t('common.back')} hitSlop={8} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <ArrowLeft size={22} color={colors.text} />
          </Pressable>
          {filter && activeLabel ? (
            <Pressable onPress={() => setFilter(null)} accessibilityRole="button" accessibilityLabel={t('misc.removeFilterA11y', { name: activeLabel })}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: radii.pill, backgroundColor: colors.accent }}>
              {React.createElement(PILL_ICON[filter], { size: 15, color: colors.white })}
              <AppText variant="label" color={colors.white}>{activeLabel}</AppText>
            </Pressable>
          ) : null}
          <TextInput
            ref={inputRef}
            value={q}
            onChangeText={setQ}
            onSubmitEditing={() => setSubmitted(term)}
            autoFocus
            placeholder={filter ? t('common.searchEllipsis') : t('contacts.searchAll')}
            placeholderTextColor={colors.textTertiary}
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            maxLength={LIMITS.search.max}
            selectionColor={colors.accentText}
            accessibilityLabel={t('common.search')}
            style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 0, paddingHorizontal: 6 }}
          />
          {/* × clears everything: the typed text and the picked filter pill (keyboard stays up) */}
          {q || filter ? (
            <Pressable onPress={() => { setQ(''); setFilter(null); inputRef.current?.focus(); }} accessibilityRole="button" accessibilityLabel={t('contacts.clearSearchFilter')} hitSlop={8} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
              <X size={19} color={colors.textSecondary} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* filter pills (hidden once one is picked — it moves into the bar, like WhatsApp) */}
      {!filter ? (
        <View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 12, gap: 8, paddingBottom: 8 }}>
            {SEARCH_FILTERS.map((f) => {
              const Icon = PILL_ICON[f.key];
              return (
                <Pressable key={f.key} onPress={() => setFilter(f.key)} accessibilityRole="button" accessibilityLabel={t('misc.filterA11y', { name: f.label })}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 7, height: 38, paddingHorizontal: 14, borderRadius: radii.pill, backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border })}>
                  <Icon size={17} color={colors.textSecondary} />
                  <AppText style={{ fontFamily: fonts.medium, fontSize: 14.5 }}>{f.label}</AppText>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      <FlatList
        data={items}
        keyExtractor={(i) => i.key}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={20}
        contentContainerStyle={{ flexGrow: 1 }}
        ListEmptyComponent={
          !term && !filter ? undefined
            : busy ? <EmptyState title={t('misc.searching')} />
              : <EmptyState title={term ? t('misc.noResultsFor', { q: term }) : activeLabel ? t('contacts.noFilterYet', { name: activeLabel.toLowerCase() }) : t('contacts.noResultsYet')} sub={term ? t('contacts.trySearch') : t('contacts.nothingMatches')} />
        }
        renderItem={({ item }) => {
          switch (item.kind) {
            case 'label':
              return <SectionLabel>{item.text}</SectionLabel>;
            case 'chat': {
              const c = item.chat;
              const title = c.isSelf ? t('contacts.nameYou', { name: getPerson('me').name }) : c.title;
              return (
                <Pressable onPress={() => openChat(c)} accessibilityRole="button" accessibilityLabel={t('contacts.openChatName', { name: title })} style={(s) => [rowStyle, pressBg(s)]}>
                  <Avatar id={c.avatarId} size={AVATAR} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <AppText style={{ flex: 1, fontSize: 16 }} numberOfLines={1}><Hl text={title} term={term} color={colors.text} bold /></AppText>
                      {c.time ? <AppText variant="caption" color={isUnread(c) ? colors.accentText : colors.textSecondary}>{c.time}</AppText> : null}
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <AppText variant="caption" numberOfLines={1} style={{ flex: 1 }}><Hl text={chatPreview(c, state.messages[c.id]).text} term={term} /></AppText>
                      {c.archived ? <AppText variant="caption" color={colors.textSecondary} style={{ borderWidth: 1, borderColor: colors.borderStrong, borderRadius: 4, paddingHorizontal: 4 }}>{t('contacts.archived')}</AppText> : null}
                    </View>
                  </View>
                </Pressable>
              );
            }
            case 'person':
              return (
                <Pressable onPress={() => openPerson(item.id)} accessibilityRole="button" accessibilityLabel={t('contacts.chatWith', { name: item.name })} style={(s) => [rowStyle, pressBg(s)]}>
                  <Avatar id={item.id} size={AVATAR} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AppText style={{ fontSize: 16 }} numberOfLines={1}><Hl text={item.name} term={term} color={colors.text} bold /></AppText>
                    {item.sub ? <AppText variant="caption" numberOfLines={1}><Hl text={item.sub} term={term} /></AppText> : null}
                  </View>
                </Pressable>
              );
            case 'message': {
              const { message: m, chat } = item;
              const who = m.senderId === 'me' ? `${t('common.you')}: ` : chat.type === 'group' ? `${getPerson(m.senderId).name.split(' ')[0]}: ` : '';
              const k = kindLabel(m);
              const link = msgFilter === 'links' ? firstLink(m) : null;
              const line = link ?? (term ? snippet(k.text, term, 80) : k.text);
              const thumb = (m.kind === 'image' && (m.media?.localUri || (!m.media?.enc && m.media?.url))) || (m.kind === 'video' && m.media?.thumb) || undefined;
              const title = chat.isSelf ? t('contacts.nameYou', { name: getPerson('me').name }) : chat.title;
              return (
                <Pressable onPress={() => openMessage(m, chat)} accessibilityRole="button" accessibilityLabel={t('contacts.messageIn', { chat: title, text: k.text })} style={(s) => [rowStyle, pressBg(s)]}>
                  <Avatar id={chat.avatarId} size={AVATAR} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 16 }} numberOfLines={1}>{title}</AppText>
                      <AppText variant="caption" color={colors.textSecondary}>{formatStamp(m.createdAt, nowMs())}</AppText>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                      {k.icon ? React.createElement(k.icon, { size: 14, color: colors.textSecondary }) : null}
                      <AppText variant="caption" numberOfLines={2} style={{ flex: 1 }}>
                        <AppText variant="caption" color={colors.textSecondary}>{who}</AppText>
                        <Hl text={line} term={term} color={link ? colors.accentText : colors.textSecondary} />
                      </AppText>
                    </View>
                  </View>
                  {thumb ? <Image source={{ uri: thumb }} style={{ width: 46, height: 46, borderRadius: 8, backgroundColor: colors.raised }} /> : null}
                </Pressable>
              );
            }
          }
        }}
        ListFooterComponent={<BottomInset extra={16} />}
      />
    </Screen>
  );
}
