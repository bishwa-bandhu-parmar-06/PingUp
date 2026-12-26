import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Pressable, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { EllipsisVertical, Megaphone, Paperclip, SendHorizontal } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog, PopupMenu, type MenuItem } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import type { MessageStatus } from '@/data/types';
import { withSystemUi } from '@/lib/appLock';
import { deliverySummary, listNameOf, resumableSend, splitReach, type BroadcastSend } from '@/lib/broadcasts';
import { copyStatuses, deleteList, newSendId, reachable, recordPerson, recordSend, useBroadcasts } from '@/lib/broadcastStore';
import { useIncognitoInput } from '@/lib/incognitoKeyboard';
import { fmtDate } from '@/i18n/format';
import { nav } from '@/lib/nav';
import { LIMITS } from '@/lib/validation';
import { formatTime, useApp } from '@/store/AppStore';
import { t, type TKey } from '@/i18n';
import { colors, fonts } from '@/theme';

const STATUS_LABEL: Record<string, TKey> = { read: 'msgExtras.statusRead', delivered: 'msgExtras.statusDelivered', sent: 'msgExtras.statusSent', pending: 'msgExtras.sending', failed: 'msgExtras.notSent' };

/** A broadcast list: what was sent, and who got it. Each copy is its own encrypted 1-to-1 message. */
export default function BroadcastScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { state, toast, sendMessage, sendMedia, openChatWith } = useApp();
  const data = useBroadcasts();
  const list = data.lists.find((l) => l.id === id);
  const sends = useMemo(() => [...(data.sends[id] ?? [])].reverse(), [data.sends, id]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [delAsk, setDelAsk] = useState(false);
  const [detail, setDetail] = useState<BroadcastSend | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const input = useRef<TextInputInstance>(null);
  const incognito = useIncognitoInput(input);
  /** send → chat → status, read from the message database (chats not opened since a restart aren't in memory) */
  const [saved, setSaved] = useState<Record<string, Record<string, MessageStatus | 'failed'>>>({});
  useEffect(() => {
    let live = true;
    void Promise.all(sends.slice(0, 50).map(async (s) => [s.id, await copyStatuses(s).catch(() => ({}))] as const))
      .then((rows) => { if (live) setSaved(Object.fromEntries(rows)); });
    return () => { live = false; };
  }, [sends]);

  const statusOf = (_person: string, chatId: string, sendId: string): MessageStatus | 'failed' | undefined => {
    const m = state.messages[chatId]?.find((x) => x.broadcastId === sendId);
    return m ? (m.failed ? 'failed' : m.status) : saved[sendId]?.[chatId];
  };
  /** older sends show their date too */
  const whenOf = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? formatTime(at) : `${fmtDate(at, { day: 'numeric', month: 'short' })}, ${formatTime(at)}`);

  /** text or one photo / video to everyone on the list who can receive it */
  const send = async (what: { text?: string; media?: { kind: 'image' | 'video'; uri: string; mimeType: string; width?: number; height?: number; durationSec?: number } }) => {
    if (!list || busy) return;
    setBusy(true);
    try {
      const reach = await reachable(list.members).catch(() => null);
      if (!reach) return toast(t('msgExtras.cantCheckReach'));
      const split = splitReach(list.members, reach, state.blocked);
      // the same text again after an interrupted send: only those it didn't reach get it
      const resume = resumableSend(data.sends[list.id], { kind: what.media?.kind ?? 'text', text: what.text });
      const to = resume ? split.to.filter((p) => resume.left!.includes(p)) : split.to;
      const skipped = resume ? split.skipped.filter((p) => resume.left!.includes(p)) : split.skipped;
      if (!to.length) return toast(t('msgExtras.nobodyCanReceive'));
      const sid = resume?.id ?? newSendId();
      if (!resume) await recordSend(list.id, { id: sid, kind: what.media?.kind ?? 'text', text: what.media ? undefined : what.text, at: Date.now(), sent: {}, skipped, left: to });
      else for (const p of skipped) await recordPerson(list.id, sid, p, null);
      let sentCount = 0;
      let skippedCount = skipped.length;
      setProgress({ done: 0, total: to.length });
      for (const [k, person] of to.entries()) {
        const chatId = state.chats.find((c) => c.type === 'direct' && c.avatarId === person)?.id ?? (await openChatWith(person));
        const ok = !!chatId && (what.media
          ? sendMedia(chatId, { ...what.media, broadcastId: sid })
          : sendMessage(chatId, what.text ?? '', undefined, { broadcastId: sid }));
        // saved as it goes: a send cut short knows who already has it
        await recordPerson(list.id, sid, person, ok ? chatId : null);
        if (ok) sentCount++;
        else skippedCount++;
        setProgress({ done: k + 1, total: to.length });
        await new Promise((r) => setTimeout(r, 120)); // paced: the server allows bursts, not floods
      }
      if (!what.media) setText('');
      if (skippedCount) toast(t('msgExtras.sentSkipped', { sent: sentCount, skipped: skippedCount }));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  const pick = async () => {
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 1, exif: false })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : null;
    if (!a) return;
    const kind = a.type === 'video' ? 'video' : 'image';
    void send({ media: { kind, uri: a.uri, mimeType: a.mimeType ?? (kind === 'video' ? 'video/mp4' : 'image/jpeg'), width: a.width, height: a.height, durationSec: a.duration ? a.duration / 1000 : undefined } });
  };

  if (!list) {
    return (
      <Screen>
        <Header title={t('msgExtras.broadcastList')} />
        <EmptyState icon={Megaphone} title={t('msgExtras.listGone')} />
      </Screen>
    );
  }
  const menu: MenuItem[] = [
    { label: t('msgExtras.editListMenu'), icon: Megaphone, onPress: () => nav.push({ pathname: '/new-broadcast', params: { id: list.id } }) },
    { label: t('msgExtras.deleteListMenu'), icon: Megaphone, danger: true, onPress: () => setDelAsk(true) },
  ];
  const summaryText = (s: BroadcastSend) => {
    const d = deliverySummary(s, (p, c) => statusOf(p, c, s.id));
    return [t('msgExtras.deliveredOf', { delivered: d.delivered, total: d.total }), d.read ? t('msgExtras.readBy', { n: d.read }) : '', d.failed ? t('msgExtras.notSentCount', { n: d.failed }) : '', d.skipped ? t('msgExtras.skippedCount', { n: d.skipped }) : ''].filter(Boolean).join(' · ');
  };

  return (
    <Screen>
      <Header title={listNameOf(list, (x) => getPerson(x).name)} subtitle={t('msgExtras.recipients', { count: list.members.length })}
        right={<IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenuOpen(true)} />} />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <FlatList
          inverted
          data={sends}
          keyExtractor={(s) => s.id}
          contentContainerStyle={{ padding: 12, gap: 10 }}
          ListEmptyComponent={<AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('msgExtras.emptyHint')}</AppText>}
          renderItem={({ item }) => (
            <Pressable onPress={() => setDetail(item)} accessibilityRole="button" accessibilityHint={t('msgExtras.showsWhoGotIt')}
              style={{ alignSelf: 'flex-end', maxWidth: '85%', padding: 10, borderRadius: 14, backgroundColor: colors.accentTint, gap: 4 }}>
              <AppText>{item.text ?? item.caption ?? (item.kind === 'image' ? `📷 ${t('common.photo')}` : item.kind === 'video' ? `🎥 ${t('common.video')}` : '')}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{`${whenOf(item.at)} · ${summaryText(item)}`}</AppText>
            </Pressable>
          )}
        />
        {progress ? (
          <AppText variant="caption" color={colors.textSecondary} accessibilityLiveRegion="polite" style={{ textAlign: 'center', paddingTop: 6 }}>
            {t('msgExtras.sendingProgress', { done: Math.min(progress.done + 1, progress.total), total: progress.total })}
          </AppText>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 8, paddingBottom: insets.bottom + 8 }}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'flex-end', minHeight: 50, borderRadius: 26, paddingHorizontal: 10, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
            <TextInput ref={input} value={text} onChangeText={setText} onFocus={incognito.onFocus} autoCorrect={incognito.autoCorrect} multiline maxLength={LIMITS.message.max} placeholder={t('common.message')} placeholderTextColor={colors.textSecondary} accessibilityLabel={t('common.message')}
              style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15.5, maxHeight: 120, paddingVertical: 12 }} />
            <IconButton icon={Paperclip} label={t('msgExtras.sendPhotoVideo')} color={colors.textSecondary} onPress={() => void pick()} />
          </View>
          <Pressable disabled={!text.trim() || busy} onPress={() => void send({ text })} accessibilityRole="button" accessibilityLabel={t('msgExtras.sendToList')}
            style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', opacity: !text.trim() || busy ? 0.5 : 1 }}>
            <SendHorizontal size={22} color={colors.white} />
          </Pressable>
        </View>
      </KeyboardAvoidingView>
      <PopupMenu visible={menuOpen} onClose={() => setMenuOpen(false)} items={menu} />
      <ConfirmDialog visible={delAsk} title={t('msgExtras.deleteListTitle')} message={t('msgExtras.deleteListBody')} confirmLabel={t('common.delete')}
        onConfirm={() => { setDelAsk(false); void deleteList(list.id).then(() => router.back()); }} onCancel={() => setDelAsk(false)} />
      <BottomSheet visible={!!detail} onClose={() => setDetail(null)} title={t('msgExtras.delivery')}>
        {detail ? (
          <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingBottom: 12 }}>
            {deliverySummary(detail, (p, c) => statusOf(p, c, detail.id)).perPerson.map((r) => (
              <Pressable key={r.id} onPress={() => { const c = detail.sent[r.id]; setDetail(null); if (c) nav.push({ pathname: '/chat/[id]', params: { id: c } }); }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 }}>
                <Avatar id={r.id} size={36} />
                <AppText style={{ flex: 1 }} numberOfLines={1}>{getPerson(r.id).name}</AppText>
                <AppText variant="caption" color={r.status === 'failed' ? colors.danger : colors.textSecondary}>{STATUS_LABEL[r.status] ? t(STATUS_LABEL[r.status]) : '—'}</AppText>
              </Pressable>
            ))}
            {detail.skipped.map((x) => (
              <View key={`s-${x}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 }}>
                <Avatar id={x} size={36} />
                <AppText style={{ flex: 1 }} numberOfLines={1}>{getPerson(x).name}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>{t('msgExtras.cantReceiveYet')}</AppText>
              </View>
            ))}
          </ScrollView>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}

