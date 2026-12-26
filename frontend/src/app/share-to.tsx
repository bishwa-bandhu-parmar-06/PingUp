import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Pressable, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, FileText, SendHorizontal } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { SearchBar } from '@/components/Controls';
import { Header } from '@/components/Header';
import { PressableScale } from '@/components/Motion';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { t } from '@/i18n';
import { useChatLock } from '@/lib/chatLock';
import { dataSettings } from '@/lib/dataSettings';
import { nav } from '@/lib/nav';
import { planShare, SHARE_MAX_CHATS, shareLabel } from '@/lib/share/shareCore';
import { shareIntake } from '@/lib/share/shareIntake';
import { shareShortcutChat } from '@/lib/shortcutsCore';
import { useApp } from '@/store/AppStore';
import { sortChats } from '@/store/reducer';
import type { Chat } from '@/data/types';
import { colors, fonts } from '@/theme';

const initialCaption = (p: ReturnType<typeof planShare> | null) =>
  p && p.items.length <= 1 && p.text ? (p.items.length ? p.text.slice(0, 1024) : p.text) : '';

/** Share → Vaanio: pick up to 5 chats, add a caption, send. Locked, archived and read-only chats aren't listed. */
export default function ShareTo() {
  const insets = useSafeAreaInsets();
  const { state, sendMediaBatch, sendMessage, toast } = useApp();
  const share = useSyncExternalStore(shareIntake.subscribe, shareIntake.current);
  const plan = useMemo(() => (share ? planShare(share) : null), [share]);
  const [q, setQ] = useState('');
  const { locked } = useChatLock();
  const listable = useCallback((c: Chat) => !c.archived && !locked.has(c.id) && !c.left
    && !(c.type === 'group' && c.adminOnlyMessages && !(c.adminIds ?? []).includes('me')), [locked]);
  // Direct Share: the chat tapped in the share sheet starts picked, only if this list may show it
  const preset = useMemo(() => {
    const id = shareShortcutChat(share?.shortcutId, state.chats.filter(listable));
    const c = id ? state.chats.find((x) => x.id === id) : undefined;
    return id && !(c?.type === 'direct' && state.blocked.includes(c.avatarId)) ? [id] : [];
  }, [share?.shortcutId, state.chats, state.blocked, listable]);
  // null until the user changes the selection
  const [chosen, setChosen] = useState<string[] | null>(null);
  const picked = chosen ?? preset;
  const setPicked = (f: (p: string[]) => string[]) => setChosen((prev) => f(prev ?? preset));
  // shared text: the message itself, or the caption of a single file (editable)
  const [caption, setCaption] = useState(() => initialCaption(share ? planShare(share) : null));
  const [busy, setBusy] = useState(false);
  // a second share while this is open: its own caption and selection
  const [shownId, setShownId] = useState(share?.id);
  if (share && share.id !== shownId) {
    setShownId(share.id);
    setCaption(initialCaption(plan));
    setChosen(null);
  }
  // leaving by Android back / gesture also drops the copied files
  const idRef = useRef(share?.id);
  useEffect(() => { idRef.current = share?.id; }, [share?.id]);
  useEffect(() => () => { if (idRef.current) shareIntake.done({ sent: false, id: idRef.current }); }, []);

  useEffect(() => { if (plan?.rejected) toast(t('accountExtras.itemsRejected', { count: plan.rejected })); }, [plan, toast]);

  const chats = useMemo(() => {
    const term = q.trim().toLowerCase();
    return sortChats(state.chats.filter((c) => listable(c) && (!term || c.title.toLowerCase().includes(term))));
  }, [state.chats, listable, q]);
  const titleOf = (id: string) => {
    const c = state.chats.find((x) => x.id === id);
    return !c ? t('accountExtras.chatFallback') : c.isSelf ? t('common.you') : c.type === 'direct' ? getPerson(c.avatarId).name : c.title;
  };

  const cancel = () => { shareIntake.done({ sent: false }); nav.back(); };
  const toggle = (id: string) => {
    if (picked.includes(id)) return setPicked((p) => p.filter((x) => x !== id));
    const c = state.chats.find((x) => x.id === id);
    if (c?.type === 'direct' && state.blocked.includes(c.avatarId)) return toast(t('accountExtras.unblockToSend'));
    if (picked.length >= SHARE_MAX_CHATS) return toast(t('accountExtras.shareMax', { count: SHARE_MAX_CHATS }));
    setPicked((p) => [...p, id]);
  };

  const send = () => {
    if (!plan || !picked.length || busy) return;
    setBusy(true);
    const quality = dataSettings.get().uploadQuality;
    const cap = caption.trim();
    let sent = 0;
    try {
      for (const id of picked) {
        let ok = false;
        if (plan.items.length) {
          ok = sendMediaBatch(id, plan.items.map((it, i) => ({
            kind: it.kind, uri: it.uri, mimeType: it.mimeType, fileName: it.kind === 'document' ? it.fileName : undefined,
            quality: it.kind === 'image' ? quality : undefined, caption: i === 0 && cap ? cap : undefined,
          })));
          // several files: the shared text goes as its own message
          if (ok && plan.items.length > 1 && plan.text) sendMessage(id, plan.text);
        } else if (cap) {
          ok = sendMessage(id, cap);
        }
        if (ok) sent += 1;
      }
    } finally {
      setBusy(false);
    }
    if (!sent) return;
    shareIntake.done({ sent: true });
    toast(sent === 1 ? t('accountExtras.sentTo', { name: titleOf(picked[0]) }) : t('accountExtras.sentToChats', { count: sent }));
    if (sent === 1) nav.replace({ pathname: '/chat/[id]', params: { id: picked[0] } });
    else nav.back();
  };

  if (!plan || (!plan.items.length && !plan.text)) {
    return (
      <Screen>
        <Header title={t('common.share')} back={cancel} />
        <View style={{ alignItems: 'center', padding: 32, gap: 12 }}>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('accountExtras.nothingToShare')}</AppText>
          <Pressable onPress={cancel} accessibilityRole="button"><AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('common.back')}</AppText></Pressable>
        </View>
      </Screen>
    );
  }

  const textOnly = !plan.items.length;
  return (
    <Screen>
      <Header title={t('accountExtras.shareTo')} subtitle={picked.length ? t('accountExtras.selectedLabel', { count: picked.length, label: shareLabel(plan) }) : shareLabel(plan)} back={cancel} />
      <View style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
        <SearchBar placeholder={t('accountExtras.searchChats')} value={q} onChangeText={setQ} />
      </View>
      <FlatList
        data={chats}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 170 }}
        ListHeaderComponent={plan.items.length ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingBottom: 8 }}>
            <FileText size={18} color={colors.textSecondary} />
            <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} style={{ flex: 1 }}>{plan.items.map((i) => i.fileName).join(', ')}</AppText>
          </View>
        ) : undefined}
        ListEmptyComponent={<AppText color={colors.textSecondary} style={{ textAlign: 'center', padding: 32 }}>{q.trim() ? t('accountExtras.noChatsMatch', { query: q.trim() }) : t('accountExtras.noChatsYet')}</AppText>}
        renderItem={({ item: c }) => {
          const on = picked.includes(c.id);
          const title = c.isSelf ? t('accountExtras.selfTitle', { name: state.profile.name }) : c.title;
          return (
            <Pressable onPress={() => toggle(c.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={title}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
              <Avatar id={c.avatarId} size={46} />
              <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15 }} numberOfLines={1}>{title}</AppText>
              <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? colors.accent : colors.borderStrong, backgroundColor: on ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {on ? <Check size={13} color="#fff" strokeWidth={3} /> : null}
              </View>
            </Pressable>
          );
        }}
      />
      <KeyboardAvoidingView behavior="padding" style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12, paddingLeft: 16, paddingRight: 14, paddingTop: 12, paddingBottom: insets.bottom + 12, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>
          <TextInput
            value={caption}
            onChangeText={setCaption}
            placeholder={textOnly ? t('common.message') : t('accountExtras.addCaption')}
            placeholderTextColor={colors.textSecondary}
            multiline
            maxLength={textOnly ? 65_536 : 1024}
            accessibilityLabel={textOnly ? t('common.message') : t('accountExtras.caption')}
            style={{ flex: 1, maxHeight: 120, minHeight: 44, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 22, backgroundColor: colors.raised, color: colors.text, fontFamily: fonts.regular, fontSize: 15 }}
          />
          <PressableScale onPress={send} disabled={busy || !picked.length || (textOnly && !caption.trim())} accessibilityLabel={picked.length ? t('accountExtras.sendTo', { names: picked.map(titleOf).join(', ') }) : t('accountExtras.pickChatFirst')}
            style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: picked.length ? colors.accent : colors.raised, alignItems: 'center', justifyContent: 'center' }}>
            {busy ? <ActivityIndicator color="#fff" /> : <SendHorizontal size={22} color={picked.length ? '#fff' : colors.textSecondary} />}
          </PressableScale>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
