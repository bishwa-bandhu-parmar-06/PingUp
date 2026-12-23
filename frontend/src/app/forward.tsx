import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Check, Send } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, SearchBar, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import type { Chat } from '@/data/types';
import { useChatLock } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { MAX_FORWARD } from '@/lib/selection';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const MAX_TARGETS = 5;
/** "self" stands for "Message yourself" until that chat exists */
const SELF = '__self__';

/** "Forward to…" — search + recent chats + groups + Message yourself, up to 5 at once (like WhatsApp). Files are
 *  forwarded by reference: the stored copy is reused, nothing is uploaded again. */
export default function ForwardTo() {
  const { from, ids } = useLocalSearchParams<{ from?: string; ids?: string }>();
  const { state, forwardMessages, openSelfChat, toast } = useApp();
  const allIds = useMemo(() => (ids ?? '').split(',').filter(Boolean), [ids]);
  // never forward a silently shortened selection: over the limit, nothing is sent and the screen says why
  const tooMany = allIds.length > MAX_FORWARD;
  const messageIds = tooMany ? [] : allIds;
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const term = q.trim().toLowerCase();

  const selfChat = state.chats.find((c) => c.isSelf);
  const { locked } = useChatLock();
  const rows = useMemo(() => {
    const recent = state.chats
      // only chats I can send to: not blocked, and not "only admins can send" groups where I'm not an admin
      // (their phones would silently drop what I forward)
      .filter((c) => !c.isSelf && !c.left && c.id !== undefined && !locked.has(c.id)
        && !(c.type === 'direct' && state.blocked.includes(c.avatarId))
        && !(c.type === 'group' && c.adminOnlyMessages && !(c.adminIds ?? []).includes('me')))
      .sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0) || Number(!!b.pinned) - Number(!!a.pinned));
    const match = (c: Chat) => !term || c.title.toLowerCase().includes(term);
    return recent.filter(match);
  }, [state.chats, state.blocked, locked, term]);
  const showSelf = !term || 'you message yourself notes'.includes(term) || state.profile.name.toLowerCase().includes(term);

  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= MAX_TARGETS ? (toast(`You can forward to up to ${MAX_TARGETS} chats`), p) : [...p, id]));

  const send = async () => {
    if (tooMany) return toast(`Forward up to ${MAX_FORWARD} messages at a time`);
    if (!from || !messageIds.length || !picked.length || busy) return;
    setBusy(true);
    let targets = picked;
    if (picked.includes(SELF)) {
      const selfId = selfChat?.id ?? (await openSelfChat());
      targets = picked.map((x) => (x === SELF ? selfId : x)).filter((x): x is string => !!x);
    }
    const ok = await forwardMessages(from, messageIds, targets);
    setBusy(false);
    if (!ok) return;
    toast(messageIds.length > 1 ? `${messageIds.length} messages forwarded` : 'Forwarded');
    if (targets.length === 1) nav.replace({ pathname: '/chat/[id]', params: { id: targets[0] } });
    else nav.back();
  };

  const row = ({ id, avatarId, title, sub }: { id: string; avatarId: string; title: string; sub?: string }) => {
    const on = picked.includes(id);
    return (
      <Pressable
        key={id}
        onPress={() => toggle(id)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={title}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: pressed ? colors.pressed : 'transparent' })}
      >
        <View>
          <Avatar id={avatarId} size={46} />
          {on ? (
            <View style={{ position: 'absolute', right: -2, bottom: -2, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Check size={12} color={colors.white} strokeWidth={3} />
            </View>
          ) : null}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }} numberOfLines={1}>{title}</AppText>
          {sub ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{sub}</AppText> : null}
        </View>
      </Pressable>
    );
  };

  return (
    <Screen>
      <Header title="Forward to…" subtitle={picked.length ? `${picked.length} of ${MAX_TARGETS} selected` : `${messageIds.length} message${messageIds.length === 1 ? '' : 's'}`} />
      {tooMany ? (
        <EmptyState title={`You can forward up to ${MAX_FORWARD} messages at a time`} sub={`${allIds.length} are selected. Go back and select fewer.`} />
      ) : (
      <FlatList
        contentContainerStyle={{ flexGrow: 1 }}
        data={rows}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View>
            <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6 }}>
              <SearchBar placeholder="Search chats and groups" value={q} onChangeText={setQ} />
            </View>
            {showSelf ? row({ id: selfChat?.id ?? SELF, avatarId: 'me', title: `${state.profile.name} (You)`, sub: 'Message yourself' }) : null}
            {rows.length ? <SectionLabel>Recent chats</SectionLabel> : null}
          </View>
        }
        ListEmptyComponent={term ? <EmptyState title={`No chats match “${q.trim()}”`} /> : <EmptyState title="No chats to forward to" sub="Blocked contacts, groups you left and groups where only admins can send aren’t listed." />}
        renderItem={({ item: c }) => row({ id: c.id, avatarId: c.avatarId, title: c.title, sub: c.type === 'group' ? 'Group' : undefined })}
        ListFooterComponent={<BottomInset extra={90} />}
      />
      )}
      {picked.length ? (
        <Pressable
          onPress={() => void send()}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Forward to ${picked.length} chat${picked.length === 1 ? '' : 's'}`}
          style={({ pressed }) => ({ position: 'absolute', right: 20, bottom: 32, width: 60, height: 60, borderRadius: 30, backgroundColor: pressed ? colors.accentHover : colors.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1, elevation: 6 })}
        >
          <Send size={24} color={colors.white} />
        </Pressable>
      ) : null}
    </Screen>
  );
}
