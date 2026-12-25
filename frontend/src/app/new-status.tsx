import React, { useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { AlignCenter, AlignLeft, AlignRight, AtSign, Check, Mic, Palette, SendHorizontal, X, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { PressableScale } from '@/components/Motion';
import { ConfirmDialog } from '@/components/Sheets';
import { StatusCamera, MAX_STATUS_VIDEO_SEC, type CapturedPhoto, type CapturedVideo } from '@/components/status/StatusCamera';
import { StatusVideo } from '@/components/status/StatusPlayback';
import { useStatusPostedOnFocus, useStatusShare } from '@/components/status/StatusShare';
import { VoiceCard, VoiceDots, VoiceLive, VoicePlayer, VoiceRecordingStrip, useVoiceStatusRecorder, type VoiceClip } from '@/components/status/VoiceStatus';
import { t, type TKey } from '@/i18n';
import { nav } from '@/lib/nav';
import { photoMime, setPendingPhotos, setPendingVideo } from '@/lib/pendingMedia';
import { getTrimmer, getVideoKit } from '@/lib/videoKit';
import { statusMentions } from '@/lib/statusMentions';
import { STATUS_BACKGROUNDS, STATUS_FONT_LABEL, STATUS_FONTS, STATUS_LOOKS, fontPreview, nextAlign, statusFontStyle, styleToSend, type StatusAlign, type StatusFont } from '@/lib/statusStyle';
import { StatusBackdrop } from '@/components/status/StatusLook';
import { STATUS_EDITOR } from '@/lib/statusEditor';
import { useApp } from '@/store/AppStore';
import { useLeaveGuard } from '@/components/leaveGuard';
import { withSystemUi } from '@/lib/appLock';
import { colors, fonts } from '@/theme';
import { useStatusBarStyle } from '@/components/Screen';

const MAX_TEXT = 700;
const MAX_CAPTION = 1024;
const SHADE = 'rgba(0,0,0,0.28)';
const BAR = 'rgba(0,0,0,0.35)';

type Mode = 'video' | 'photo' | 'text' | 'voice';
type Panel = 'none' | 'colors' | 'fonts';
const MODES: { key: Mode; label: TKey; a11y: TKey }[] = [
  { key: 'video', label: 'common.video', a11y: 'status.videoStatus' },
  { key: 'photo', label: 'common.photo', a11y: 'status.photoStatus' },
  { key: 'text', label: 'status.modeText', a11y: 'status.textStatus' },
  { key: 'voice', label: 'status.modeVoice', a11y: 'status.voiceStatus' },
];

/** Round translucent button on the background (×, Aa, palette, @). */
function RoundButton({ icon: Icon, text, label, onPress, size = 52 }: { icon?: LucideIcon; text?: string; label: string; onPress: () => void; size?: number }) {
  return (
    <PressableScale onPress={onPress} scaleTo={0.9} accessibilityRole="button" accessibilityLabel={label}
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: SHADE, alignItems: 'center', justifyContent: 'center' }}>
      {Icon ? <Icon size={24} color="#fff" /> : <AppText style={{ fontFamily: fonts.semibold, fontSize: 18 }} color="#fff">{text}</AppText>}
    </PressableScale>
  );
}

/** Updates › ✎ — WhatsApp's status composer, four modes along the bottom. */
export default function NewStatus() {
  useStatusBarStyle('light'); // always dark: light status-bar icons while focused
  const insets = useSafeAreaInsets();
  const { postStatus, toast } = useApp();
  const share = useStatusShare();
  /** uri: a photo from a chat (viewer › Add to status) — only PingUp's own decrypted file:// copies */
  const params = useLocalSearchParams<{ source?: string; uri?: string; mime?: string }>();
  const [text, setText] = useState('');
  const [caption, setCaption] = useState('');
  const [bg, setBg] = useState(0);
  const [font, setFont] = useState<StatusFont>('bold');
  const [align, setAlign] = useState<StatusAlign>('center');
  const look = STATUS_LOOKS[bg] ?? STATUS_LOOKS[0];
  const [panel, setPanel] = useState<Panel>('none');
  const [video, setVideo] = useState<CapturedVideo | null>(null);
  const [mode, setMode] = useState<Mode>(() => (params.uri || params.source === 'camera' || params.source === 'gallery' ? 'photo' : 'text'));
  const [camRecording, setCamRecording] = useState(false);
  const voice = useVoiceStatusRecorder(toast, (c) => void post(c));
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(false);
  const [asked, setAsked] = useState(false);
  /** back / × with an unposted status: "Discard status?" — then carry on leaving */
  const [leave, setLeave] = useState<(() => void) | null>(null);

  // a new status starts with nobody mentioned (and leaves nothing behind)
  useEffect(() => {
    statusMentions.clear();
    return () => statusMentions.clear();
  }, []);

  /** a photo (camera, gallery, or a chat's photo) opens the photo editor */
  const editPhotos = useCallback((photos: CapturedPhoto[]) => {
    setPendingPhotos(STATUS_EDITOR, photos);
    nav.push({ pathname: '/media-preview', params: { chatId: STATUS_EDITOR, target: 'status' } });
  }, []);
  /** a video opens the video editor (trim, music, stickers…) — or, in builds that can't edit video, the simple preview */
  const editVideo = useCallback((v: CapturedVideo) => {
    if (!getVideoKit() || !getTrimmer()) {
      if (v.durationSec && v.durationSec > MAX_STATUS_VIDEO_SEC + 0.5) return toast(t('status.pickVideoUpTo', { count: MAX_STATUS_VIDEO_SEC }));
      setMode('video');
      setVideo(v);
      setCaption('');
      return;
    }
    setPendingVideo(STATUS_EDITOR, { uri: v.uri, durationSec: v.durationSec });
    nav.push({ pathname: '/video-preview', params: { chatId: STATUS_EDITOR, target: 'status' } });
  }, [toast]);
  // posted from the photo editor: this screen closes too
  useStatusPostedOnFocus(useCallback(() => setPosted(true), []));

  // opened with a photo (chat › Add to status) or from the Updates gallery shortcut: once
  if (!asked && (params.uri?.startsWith('file:') || params.source === 'gallery')) {
    setAsked(true);
    if (params.uri?.startsWith('file:')) {
      editPhotos([{ uri: params.uri, mimeType: params.mime && /^image\/(jpeg|png|webp|heic)$/.test(params.mime) ? params.mime : 'image/jpeg' }]);
    } else {
      void (async () => {
        const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 0.85, exif: false })).catch(() => null);
        const a = r && !r.canceled ? r.assets[0] : undefined;
        if (!a) return;
        if (a.type === 'video') {
          const secs = a.duration ? a.duration / 1000 : undefined;
          editVideo({ uri: a.uri, mimeType: a.mimeType && /^video\/(mp4|quicktime)$/.test(a.mimeType) ? a.mimeType : 'video/mp4', durationSec: secs });
        } else {
          editPhotos([{ uri: a.uri, mimeType: photoMime(a.mimeType) }]);
        }
      })();
    }
  }

  const choose = (m: Mode) => {
    if (camRecording || voice.recording) return;
    setPanel('none');
    if (m === 'voice' && bg >= STATUS_BACKGROUNDS.length) setBg(0);
    setMode(m);
  };

  /* ---------- what's being posted ---------- */
  const showCamera = mode === 'photo' || (mode === 'video' && !video);
  const hasContent = mode === 'text' ? text.trim().length > 0 : mode === 'voice' ? !!voice.clip : mode === 'video' && !!video;
  const hasDraft = !posted && (text.trim().length > 0 || !!video || !!voice.clip || voice.recording || camRecording);
  const canPost = !posting && hasContent;

  useLeaveGuard(hasDraft, (repeat) => setLeave(() => repeat));
  // after posting: leave once the guard above has been lifted
  useEffect(() => {
    if (posted) nav.back();
  }, [posted]);

  /** `sent`: a voice recording posted straight from its send button */
  async function post(sent?: VoiceClip) {
    const clip = sent ?? voice.clip;
    if (posting || !(sent || canPost) || !share.checkMentions()) return;
    setPosting(true);
    const who = { audience: share.audience, mentions: share.mentions, allowShare: share.allowShare, scheduleAt: share.scheduleAt };
    const ok = await postStatus(
      mode === 'video' && video ? { kind: 'video', uri: video.uri, mimeType: video.mimeType, caption: caption.trim() || undefined, durationSec: video.durationSec, ...who }
        : mode === 'voice' && clip ? { kind: 'voice', uri: clip.uri, mimeType: 'audio/mp4', background: look.background, durationSec: clip.durationSec, ...who }
          : { kind: 'text', text: text.trim(), background: look.background, font, style: styleToSend(look, align), ...who },
    );
    setPosting(false);
    if (!ok) return;
    share.postedToast();
    setPosted(true);
  }

  const editingLook = panel !== 'none';
  const coloured = mode === 'text' || mode === 'voice';

  const modesBar = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={{ flex: 1 }} contentContainerStyle={{ gap: 4, alignItems: 'center' }} accessibilityRole="tablist">
      {MODES.map((m) => {
        const on = m.key === mode;
        return (
          <Pressable key={m.key} onPress={() => choose(m.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={t(m.a11y)}
            style={({ pressed }) => ({ paddingHorizontal: 18, paddingVertical: 10, borderRadius: 22, backgroundColor: on ? 'rgba(255,255,255,0.2)' : pressed ? 'rgba(255,255,255,0.08)' : 'transparent' })}>
            <AppText color="#fff" style={{ fontFamily: on ? fonts.semibold : fonts.medium, fontSize: 15.5 }}>{t(m.label)}</AppText>
          </Pressable>
        );
      })}
    </ScrollView>
  );

  const discardDialog = (
    <ConfirmDialog
      visible={!!leave}
      title={t('status.discardTitle')}
      message={t('status.discardMsg')}
      confirmLabel={t('status.discard')}
      onConfirm={() => { const go = leave; setLeave(null); go?.(); }}
      onCancel={() => setLeave(null)}
    />
  );

  /* ---------- Photo / Video: the camera ---------- */
  if (showCamera) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        <View style={{ flex: 1, paddingTop: insets.top + 8 }}>
          <StatusCamera
            key={mode}
            video={mode === 'video'}
            onPhoto={(p) => editPhotos([p])}
            onVideo={editVideo}
            onClose={() => nav.back()}
            onRecording={setCamRecording}
          />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingTop: 12, paddingBottom: insets.bottom + 12, opacity: camRecording ? 0 : 1 }} pointerEvents={camRecording ? 'none' : 'auto'}>
          {modesBar}
        </View>
        {discardDialog}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: coloured ? look.background : '#000' }}>
      {mode === 'text' ? <StatusBackdrop background={look.background} style={look} /> : null}
      {mode === 'video' && video ? <StatusVideo uri={video.uri} paused={posting} label={t('status.selectedVideo')} /> : null}

      {/* top: Done + (Aa ⇄ palette) while picking a look · × Aa palette (text) · × palette (voice) · × (video) */}
      <View style={{ paddingTop: insets.top + 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {editingLook ? (
          <Pressable onPress={() => setPanel('none')} accessibilityRole="button" accessibilityLabel={t('common.done')}
            style={({ pressed }) => ({ height: 50, paddingHorizontal: 30, borderRadius: 25, backgroundColor: pressed ? 'rgba(255,255,255,0.85)' : '#fff', alignItems: 'center', justifyContent: 'center' })}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color="#111">{t('common.done')}</AppText>
          </Pressable>
        ) : (
          <RoundButton icon={X} label={t('common.close')} onPress={() => nav.back()} />
        )}
        <View style={{ flex: 1 }} />
        {mode === 'text' ? (
          panel === 'colors' ? <RoundButton text="Aa" label={t('status.chooseFont')} onPress={() => setPanel('fonts')} />
            : panel === 'fonts' ? <RoundButton icon={Palette} label={t('status.chooseBg')} onPress={() => setPanel('colors')} />
              : (
                <>
                  <RoundButton icon={align === 'left' ? AlignLeft : align === 'right' ? AlignRight : AlignCenter} label={t('status.alignA11y', { align: t(align === 'left' ? 'status.alignLeft' : align === 'right' ? 'status.alignRight' : 'status.alignCenter') })} onPress={() => setAlign(nextAlign)} />
                  <RoundButton text="Aa" label={t('status.chooseFont')} onPress={() => setPanel('fonts')} />
                  <RoundButton icon={Palette} label={t('status.chooseBg')} onPress={() => setPanel('colors')} />
                </>
              )
        ) : mode === 'voice' && !editingLook ? (
          <RoundButton icon={Palette} label={t('status.chooseBg')} onPress={() => setPanel('colors')} />
        ) : null}
      </View>

      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <View style={{ flex: 1, justifyContent: mode === 'video' ? 'flex-end' : 'center' }}>
          {mode === 'video' ? (
            <TextInput
              value={caption}
              onChangeText={setCaption}
              placeholder={t('status.addCaption')}
              placeholderTextColor="rgba(255,255,255,0.7)"
              multiline
              maxLength={MAX_CAPTION}
              selectionColor="#fff"
              accessibilityLabel={t('status.caption')}
              style={{ color: '#fff', fontFamily: fonts.regular, fontSize: 16, marginHorizontal: 12, marginBottom: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 24, backgroundColor: 'rgba(0,0,0,0.5)' }}
            />
          ) : mode === 'voice' ? (
            <VoiceCard personId="me">
              {voice.recording ? <VoiceLive elapsed={voice.elapsed} levels={voice.levels} />
                : voice.clip ? <VoicePlayer uri={voice.clip.uri} durationSec={voice.clip.durationSec} levels={voice.clip.levels} onDelete={voice.discard} />
                  : <VoiceDots />}
            </VoiceCard>
          ) : (
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder={t('status.typeStatus')}
              placeholderTextColor="rgba(255,255,255,0.55)"
              multiline
              maxLength={MAX_TEXT}
              autoFocus={!params.source}
              selectionColor="#fff"
              accessibilityLabel={t('status.statusText')}
              style={[{ color: '#fff', fontSize: 32, lineHeight: 42, textAlign: align, paddingHorizontal: 28 }, statusFontStyle(font)]}
            />
          )}
          {mode === 'voice' && !voice.clip && !voice.recording ? (
            <AppText color="rgba(255,255,255,0.8)" style={{ textAlign: 'center', marginTop: 14, fontSize: 14 }}>{t('status.holdMicHint')}</AppText>
          ) : null}
          {share.mentionChips}
        </View>

        {/* colour / font rows */}
        {panel === 'colors' ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: 14, paddingHorizontal: 18, paddingVertical: 14 }}>
            {/* voice statuses take a solid colour only */}
            {(mode === 'voice' ? STATUS_LOOKS.slice(0, STATUS_BACKGROUNDS.length) : STATUS_LOOKS).map((l, i) => (
              <Pressable key={l.gradient ? l.gradient.join('-') : l.background} onPress={() => setBg(i)} accessibilityRole="radio" accessibilityState={{ checked: i === bg }} accessibilityLabel={l.gradient ? t('status.gradientBg', { n: i + 1 - STATUS_BACKGROUNDS.length }) : t('status.bgColour', { n: i + 1 })}
                style={{ width: 54, height: 54, borderRadius: 27, overflow: 'hidden', backgroundColor: l.background, borderWidth: i === bg ? 2.5 : 1, borderColor: i === bg ? '#fff' : 'rgba(255,255,255,0.35)', alignItems: 'center', justifyContent: 'center' }}>
                {l.gradient ? <StatusBackdrop background={l.background} style={l} /> : null}
                {i === bg ? <Check size={22} color="#fff" strokeWidth={3} /> : null}
              </Pressable>
            ))}
          </ScrollView>
        ) : panel === 'fonts' ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: 14, paddingHorizontal: 18, paddingVertical: 14 }}>
            {STATUS_FONTS.map((f) => {
              const on = f === font;
              return (
                <Pressable key={f} onPress={() => setFont(f)} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={t('status.fontA11y', { name: t(STATUS_FONT_LABEL[f]) })}
                  style={{ width: 54, height: 54, borderRadius: 27, backgroundColor: on ? '#fff' : SHADE, alignItems: 'center', justifyContent: 'center' }}>
                  <AppText color={on ? '#111' : '#fff'} style={[{ fontSize: 19 }, statusFontStyle(f)]} numberOfLines={1}>{fontPreview(text)}</AppText>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {/* @ mention, once there's something to post */}
        {hasContent && !editingLook ? (
          <View style={{ alignItems: 'flex-end', paddingHorizontal: 16, paddingBottom: 10 }}>
            <RoundButton icon={AtSign} label={share.mentions.length ? t('status.mentionsEdit', { count: share.mentions.length }) : t('status.mentionSomeone')} onPress={share.openMentions} size={56} />
          </View>
        ) : null}

        {/* bottom: with something to post → audience + send; voice → modes (or the recording strip) + the mic, which becomes Send while recording */}
        {hasContent ? share.renderBar({ canPost, posting, onPost: () => void post(), bottomInset: insets.bottom }) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 10, paddingTop: 10, paddingBottom: insets.bottom + 10, backgroundColor: BAR }}>
            {mode === 'voice' && voice.recording ? <VoiceRecordingStrip elapsed={voice.elapsed} slide={voice.slide} handsFree={voice.handsFree} onDelete={voice.cancel} /> : modesBar}
            {mode === 'voice' ? (
              <View
                {...voice.micHandlers}
                accessible
                accessibilityRole="button"
                accessibilityLabel={voice.handsFree ? t('status.postStatus') : t('status.holdToRecordVoice')}
                accessibilityHint={voice.handsFree ? undefined : t('status.slideLeftCancel')}
                style={{
                  width: voice.recording ? 66 : 56, height: voice.recording ? 66 : 56, borderRadius: 33,
                  backgroundColor: voice.recording ? colors.accent : 'rgba(0,0,0,0.6)',
                  alignItems: 'center', justifyContent: 'center',
                  transform: [{ translateX: voice.slide }],
                }}>
                {/* the icon changes under a held finger: touches must land on the button, or letting go is never heard */}
                <View pointerEvents="none">{voice.recording ? <SendHorizontal size={28} color="#fff" /> : <Mic size={24} color="#fff" />}</View>
              </View>
            ) : null}
          </View>
        )}
      </KeyboardAvoidingView>

      {share.renderSheet({ canPost, onPost: () => void post() })}
      {discardDialog}
      {posting ? <Pressable style={StyleSheet.absoluteFill} accessibilityLabel={t('status.posting')} /> : null}
    </View>
  );
}
