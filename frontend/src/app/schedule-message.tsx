import React, { useMemo, useRef, useState } from 'react';
import { Image, KeyboardAvoidingView, Pressable, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { CalendarClock, ImagePlus, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Chip } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import type { Message } from '@/data/types';
import { withSystemUi } from '@/lib/appLock';
import { composerSchedule } from '@/lib/chatExtras';
import { dataSettings } from '@/lib/dataSettings';
import { useIncognitoInput } from '@/lib/incognitoKeyboard';
import { formatBytes } from '@/lib/storage/paths';
import { mentionsEveryone } from '@/lib/textFormat';
import { fileBytes, inlineThumb, prepareVideo } from '@/lib/videoKit';
import { MAX_VIDEO_BYTES } from '@/lib/videoMath';
import { openNativePicker } from '@/lib/datePicker';
import { fallbackImage, prepareImage } from '@/lib/imagePrep';
import { firstUrl, safeUrl } from '@/lib/linkPreview';
import { fetchLinkPreview, linkPreviewSetting } from '@/lib/linkPreviewFetch';
import { quickTimes, scheduleTimeProblem, whenLabel, SCHEDULE_MAX_MS } from '@/lib/scheduledMessages';
import { editScheduled, scheduleMessage, schedulingAvailable, useScheduled } from '@/lib/scheduledStore';
import { LIMITS } from '@/lib/validation';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { errorText } from '@/services/api';
import { colors, fonts } from '@/theme';

interface Picked { uri: string; mimeType: string; width?: number; height?: number; durationSec?: number; kind: 'image' | 'video' }
const withTimeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

/** Schedule a message (or edit one): text and/or one photo / video, and when it goes out. */
export default function ScheduleMessage() {
  const { chatId, text: given, editId, fromComposer } = useLocalSearchParams<{ chatId: string; text?: string; editId?: string; fromComposer?: string }>();
  const { state, toast } = useApp();
  const chat = state.chats.find((c) => c.id === chatId);
  const editing = useScheduled().find((x) => x.id === editId);
  const [text, setText] = useState(() => (editing ? (editing.message.kind === 'text' ? editing.message.text : editing.message.caption) ?? '' : given ?? ''));
  const [picked, setPicked] = useState<Picked | null>(null);
  const [at, setAt] = useState<number | null>(() => editing?.sendAt ?? null);
  const [busy, setBusy] = useState(false);
  const input = useRef<TextInputInstance>(null);
  const incognito = useIncognitoInput(input);
  const quick = useMemo(() => quickTimes(nowMs()), []);
  const problem = at === null ? t('msgExtras.pickWhen') : scheduleTimeProblem(at, nowMs());
  const hasMedia = !!picked || !!editing?.message.media;
  const canSend = !busy && !problem && (text.trim().length > 0 || hasMedia) && schedulingAvailable();

  const pickMedia = async () => {
    // the system photo picker: no storage permission
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 1, exif: false })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : null;
    if (!a) return;
    const kind = a.type === 'video' ? 'video' : 'image';
    setPicked({ uri: a.uri, mimeType: a.mimeType ?? (kind === 'video' ? 'video/mp4' : 'image/jpeg'), width: a.width, height: a.height, durationSec: a.duration ? a.duration / 1000 : undefined, kind });
  };
  const pickTime = () => {
    const base = new Date(at ?? nowMs() + 3_600_000);
    const ok = openNativePicker({
      value: base, mode: 'date', minimumDate: new Date(),
      onPick: (day) => openNativePicker({
        value: base, mode: 'time',
        onPick: (time) => setAt(new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.getHours(), time.getMinutes()).getTime()),
      }),
    });
    if (!ok) toast(t('msgExtras.pickAboveTime'));
  };

  const go = async () => {
    if (!chat || at === null || !canSend) return;
    setBusy(true);
    try {
      const body = text.trim();
      if (editing) {
        await editScheduled(editing.id, { sendAt: at, ...(editing.message.kind === 'text' ? { text: body } : { caption: body || undefined }) });
      } else {
        const id = `m${nowMs().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
        // Hold Send in the composer: its reply quote goes along
        const replyTo = fromComposer ? composerSchedule.replyFor(chat.id) : undefined;
        const admin = chat.type === 'group' && (chat.adminIds ?? []).includes('me');
        let m: Message = { id, clientId: id, chatId: chat.id, senderId: 'me', kind: 'text', text: body, createdAt: at, replyTo, everyone: (admin && mentionsEveryone(body)) || undefined };
        if (picked) {
          const quality = dataSettings.get().uploadQuality;
          let media: { uri: string; width: number; height: number; mimeType: string; thumb?: string };
          if (picked.kind === 'image') {
            // photos: resized, location and camera details removed, like any photo sent
            media = await prepareImage(picked, quality).catch(() => fallbackImage(picked));
          } else {
            // videos: compressed for the upload quality and location removed, like a chat video
            const dur = picked.durationSec ?? 0;
            const out = await prepareVideo(picked.uri, { trim: { start: 0, end: dur }, total: dur, mute: false, hd: quality !== 'standard', quality, width: picked.width, height: picked.height });
            if (!out) throw new Error(t('msgScreens.videoNeedsUpdateShort'));
            if (fileBytes(out) > MAX_VIDEO_BYTES) {
              throw new Error(t(quality === 'original' ? 'msgScreens.videoTooBigOrHd' : quality === 'hd' ? 'msgScreens.videoTooBigOrStandard' : 'msgScreens.videoTooBig', { size: formatBytes(MAX_VIDEO_BYTES) }));
            }
            media = { uri: out, width: picked.width ?? 0, height: picked.height ?? 0, mimeType: 'video/mp4', thumb: (await inlineThumb(out))?.dataUri };
          }
          m = { ...m, kind: picked.kind, text: undefined, caption: body || undefined, durationSec: picked.durationSec ? Math.round(picked.durationSec) : undefined,
            media: { localUri: media.uri, mimeType: media.mimeType, width: media.width, height: media.height, durationSec: picked.durationSec, thumb: media.thumb } };
        } else if (linkPreviewSetting.get()) {
          const url = firstUrl(body);
          const card = url && safeUrl(url) ? await withTimeout(fetchLinkPreview(url), 7000).catch(() => null) : null;
          if (card) m = { ...m, linkPreview: card };
        }
        await scheduleMessage(m, at);
        if (fromComposer) composerSchedule.done(chat.id);
      }
      toast(t('msgExtras.scheduledFor', { when: whenLabel(at, nowMs()) }));
      router.back();
    } catch (e) {
      // server codes in the app language (blocked, expired upload…); our own errors already are
      const code = (e as { code?: string }).code;
      toast(code === 'media_expired' ? t('msgExtras.mediaExpired') : errorText(e, t('msgExtras.scheduleFailed'), { local: true }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title={editing ? t('msgExtras.editScheduledTitle') : t('msgExtras.scheduleTitle')} subtitle={chat?.title} />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
          <View style={{ borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 10 }}>
            <TextInput ref={input} value={text} onChangeText={setText} onFocus={incognito.onFocus} autoCorrect={incognito.autoCorrect} multiline maxLength={LIMITS.message.max} placeholder={hasMedia ? t('msgExtras.addCaption') : t('common.message')} placeholderTextColor={colors.textSecondary}
              accessibilityLabel={t('common.message')} style={{ minHeight: 80, maxHeight: 220, color: colors.text, fontFamily: fonts.regular, fontSize: 15.5, textAlignVertical: 'top' }} />
            {picked ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {picked.kind === 'image' ? <Image source={{ uri: picked.uri }} style={{ width: 64, height: 64, borderRadius: 10 }} /> : <View style={{ width: 64, height: 64, borderRadius: 10, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}><AppText variant="caption">{t('common.video')}</AppText></View>}
                <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1 }}>{picked.kind === 'image' ? t('msgExtras.photoUploadNote') : t('msgExtras.videoUploadNote')}</AppText>
                <IconButton icon={X} label={t('common.remove')} size={18} box={34} color={colors.textSecondary} onPress={() => setPicked(null)} />
              </View>
            ) : editing?.message.media ? (
              <AppText variant="caption" color={colors.textSecondary}>{editing.message.kind === 'video' ? t('msgExtras.videoAttached') : t('msgExtras.photoAttached')}</AppText>
            ) : (
              <Pressable onPress={() => void pickMedia()} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start' }}>
                <ImagePlus size={18} color={colors.accentText} />
                <AppText style={{ fontFamily: fonts.medium }} color={colors.accentText}>{t('msgExtras.addPhotoOrVideo')}</AppText>
              </Pressable>
            )}
          </View>

          <View style={{ gap: 10 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{t('msgExtras.sendAt')}</AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {quick.map((q) => <Chip key={q.label} label={q.label} active={at === q.at} onPress={() => setAt(q.at)} />)}
            </View>
            <Pressable onPress={pickTime} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 14, backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border })}>
              <CalendarClock size={20} color={colors.accentText} />
              <View style={{ flex: 1 }}>
                <AppText style={{ fontFamily: fonts.medium }}>{at ? whenLabel(at, nowMs()) : t('msgExtras.pickDateTime')}</AppText>
                <AppText variant="caption" color={at && problem ? colors.danger : colors.textSecondary}>{at && problem ? problem : t('msgExtras.scheduleRange', { days: SCHEDULE_MAX_MS / 86_400_000 })}</AppText>
              </View>
            </Pressable>
          </View>

          <AppText variant="caption" color={colors.textSecondary}>
            {t('msgExtras.scheduleExplain')}
          </AppText>
          {!schedulingAvailable() ? <AppText variant="caption" color={colors.danger}>{t('msgExtras.needsConnectionDot')}</AppText> : null}
          <Button title={busy ? t('msgExtras.scheduling') : editing ? t('common.save') : t('msgExtras.schedule')} onPress={() => void go()} disabled={!canSend} />
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

