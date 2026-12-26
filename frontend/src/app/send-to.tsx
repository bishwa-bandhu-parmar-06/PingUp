import React, { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, CircleDashed, SendHorizontal, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { SearchBar } from '@/components/Controls';
import { Header } from '@/components/Header';
import { PressableScale } from '@/components/Motion';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { MAX_STATUS_VIDEO_SEC } from '@/components/status/StatusCamera';
import { clearOutgoing, peekOutgoing } from '@/lib/pendingMedia';
import { useChatLock } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { sortChats } from '@/store/reducer';
import { colors, fonts } from '@/theme';

/** at most this many chats at once (WhatsApp: 5 for forwarded media) */
export const MAX_SEND_TO = 5;
const MY_STATUS = '__status__';

/** "Send to…" (WhatsApp) after editing a photo / video from the Chats tab camera, or sharing someone's status: My
 *  status at the top, then chats — tick up to 5, then send. Each chat gets its own end-to-end encrypted copy. */
export default function SendTo() {
  const { depth } = useLocalSearchParams<{ depth?: string }>();
  const insets = useSafeAreaInsets();
  const { state, sendMediaBatch, postStatus, toast } = useApp();
  const [items] = useState(peekOutgoing);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const { locked } = useChatLock();
  const chats = useMemo(() => {
    const term = q.trim().toLowerCase();
    // only chats I can still send to: not groups I left, nor "only admins can send" groups where I'm not one
    return sortChats(state.chats.filter((c) => !c.archived && !locked.has(c.id) && !c.left
      && !(c.type === 'group' && c.adminOnlyMessages && !(c.adminIds ?? []).includes('me'))
      && (!term || c.title.toLowerCase().includes(term))));
  }, [state.chats, locked, q]);
  const titleOf = (id: string) => {
    if (id === MY_STATUS) return t('msgScreens.myStatus');
    const c = state.chats.find((x) => x.id === id);
    return !c ? t('msgScreens.chat') : c.isSelf ? t('common.you') : c.type === 'direct' ? getPerson(c.avatarId).name : c.title;
  };
  const statusOk = !!items?.every((m) => m.kind === 'image' || (m.durationSec ?? 0) <= MAX_STATUS_VIDEO_SEC + 1);

  const toggle = (id: string) => {
    if (picked.includes(id)) return setPicked((p) => p.filter((x) => x !== id));
    if (id === MY_STATUS && !statusOk) return toast(t('msgScreens.statusVideoMaxTrimFirst', { count: MAX_STATUS_VIDEO_SEC }));
    const c = state.chats.find((x) => x.id === id);
    if (c?.type === 'direct' && state.blocked.includes(c.avatarId)) return toast(t('msgScreens.unblockToSendThem'));
    if (picked.length >= MAX_SEND_TO) return toast(t('msgScreens.maxSendTo', { count: MAX_SEND_TO }));
    setPicked((p) => [...p, id]);
  };

  const close = () => {
    const n = Math.max(1, Math.min(4, parseInt(depth ?? '1', 10) || 1));
    if (router.canDismiss()) router.dismiss(n);
    else nav.back();
  };

  const send = async () => {
    if (!items?.length || !picked.length || busy) return;
    setBusy(true);
    let sent = 0;
    try {
      for (const id of picked) {
        if (id === MY_STATUS) {
          let ok = true;
          for (const m of items) {
            ok = (await postStatus(m.kind === 'image'
              ? { kind: 'image', uri: m.uri, mimeType: m.mimeType, caption: m.caption }
              : { kind: 'video', uri: m.uri, mimeType: m.mimeType, caption: m.caption, durationSec: m.durationSec })) && ok;
          }
          if (ok) sent += 1;
          continue;
        }
        const ok = sendMediaBatch(id, items.map((m) => ({ ...m, viewOnce: m.viewOnce && items.length === 1 })));
        if (ok) sent += 1;
      }
    } finally {
      setBusy(false);
    }
    if (!sent) return;
    clearOutgoing();
    toast(sent === 1 ? t('msgScreens.sentToName', { name: titleOf(picked[0]) }) : t('msgScreens.sentToChats', { count: sent }));
    close();
  };

  if (!items?.length) {
    return (
      <Screen>
        <Header title={t('msgScreens.sendTo')} />
        <View style={{ alignItems: 'center', padding: 32, gap: 12 }}>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('msgScreens.nothingToSend')}</AppText>
          <Pressable onPress={nav.back} accessibilityRole="button"><AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('common.back')}</AppText></Pressable>
        </View>
      </Screen>
    );
  }

  const what = items.length > 1 ? t('msgScreens.itemCount', { count: items.length }) : items[0].kind === 'video' ? (items[0].gif ? 'GIF' : t('common.video')) : t('common.photo');
  return (
    <Screen>
      <Header title={t('msgScreens.sendTo')} subtitle={picked.length ? t('msgScreens.selectedWhat', { count: picked.length, what }) : what} />
      <View style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
        <SearchBar placeholder={t('msgScreens.searchNameOrChat')} value={q} onChangeText={setQ} />
      </View>
      <FlatList
        data={chats}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 120 }}
        ListHeaderComponent={(
          <View>
            {!q.trim() ? (
              <Row id={MY_STATUS} title={t('msgScreens.myStatus')} sub={statusOk ? t('msgScreens.statusVisible24h') : t('msgScreens.videosOverCantStatus', { count: MAX_STATUS_VIDEO_SEC })} on={picked.includes(MY_STATUS)} onPress={() => toggle(MY_STATUS)}
                lead={<View style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}><CircleDashed size={24} color={colors.accentText} /></View>} />
            ) : null}
            {chats.length ? <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 6, fontSize: 14 }}>{t('msgScreens.recentChats')}</AppText> : null}
          </View>
        )}
        ListEmptyComponent={<AppText color={colors.textSecondary} style={{ textAlign: 'center', padding: 32 }}>{q.trim() ? t('msgScreens.noChatsMatch', { q: q.trim() }) : t('msgScreens.noChatsYet')}</AppText>}
        renderItem={({ item: c }) => (
          <Row id={c.id} title={c.isSelf ? t('msgScreens.meYou', { name: state.profile.name }) : c.title} sub={c.type === 'group' ? t('common.group') : c.isSelf ? t('msgScreens.messageYourself') : t('msgScreens.chat')} on={picked.includes(c.id)} onPress={() => toggle(c.id)}
            lead={<Avatar id={c.avatarId} size={46} />} />
        )}
      />

      {picked.length ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 14, paddingTop: 12, paddingBottom: insets.bottom + 12, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: 8, alignItems: 'center' }}>
            {picked.map((id) => (
              <Pressable key={id} onPress={() => toggle(id)} accessibilityRole="button" accessibilityLabel={t('msgScreens.removeName', { name: titleOf(id) })}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 8, height: 34, borderRadius: 17, backgroundColor: colors.raised }}>
                <AppText numberOfLines={1} style={{ fontSize: 14, maxWidth: 140 }}>{titleOf(id)}</AppText>
                <X size={14} color={colors.textSecondary} />
              </Pressable>
            ))}
          </ScrollView>
          <PressableScale onPress={() => void send()} disabled={busy} accessibilityLabel={t('msgScreens.sendToNames', { names: picked.map(titleOf).join(', ') })}
            style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
            {busy ? <ActivityIndicator color="#fff" /> : <SendHorizontal size={24} color="#fff" />}
          </PressableScale>
        </View>
      ) : null}
    </Screen>
  );
}

function Row({ id, title, sub, on, lead, onPress }: { id: string; title: string; sub: string; on: boolean; lead: React.ReactNode; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={title} testID={`send-to-${id}`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
      <View>
        {lead}
        {on ? (
          <View style={{ position: 'absolute', right: -2, bottom: -2, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
            <Check size={11} color="#fff" strokeWidth={3} />
          </View>
        ) : null}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }} numberOfLines={1}>{title}</AppText>
        <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{sub}</AppText>
      </View>
      <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? colors.accent : colors.borderStrong, backgroundColor: on ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
        {on ? <Check size={13} color="#fff" strokeWidth={3} /> : null}
      </View>
    </Pressable>
  );
}
