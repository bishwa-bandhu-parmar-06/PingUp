import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, PanResponder, Pressable, View, useAnimatedValue } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { ChevronUp, Image as GalleryIcon, RefreshCcw, X, Zap, ZapOff } from 'lucide-react-native';
import type { CameraView as CameraViewType } from 'expo-camera';
import { AppText } from '@/components/AppText';
import { useLatest } from '@/components/editor/EditCanvas';
import { openAppSettings } from '@/lib/appPermissions';
import { pinchZoom } from '@/lib/editorMath';
import { micReady } from '@/lib/micReady';
import { nav } from '@/lib/nav';
import { photoMime, PICK_CHAT, setPendingPhotos, setPendingVideo } from '@/lib/pendingMedia';
import { nowMs } from '@/lib/time';
import { getCameraKit } from '@/lib/videoKit';
import { clipTime, MAX_VIDEO_BYTES } from '@/lib/videoMath';
import { dataSettings } from '@/lib/dataSettings';
import { MAX_BATCH_PHOTOS, useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';
import { withSystemUi } from '@/lib/appLock';
import { useStatusBarStyle } from '@/components/Screen';

/** Longest video the camera records in one go. */
const MAX_RECORD_SEC = 5 * 60;
/** HD / Original upload quality sends a video as recorded (no re-encode): record 1080p at ~6 Mbit/s and stop at the
 *  size that can still be sent (about 40 s). */
const HD_RECORD = { quality: '1080p', bitrate: 6_000_000 } as const;
type Flash = 'off' | 'on' | 'auto';
const NEXT_FLASH: Record<Flash, Flash> = { off: 'auto', auto: 'on', on: 'off' };
const FLASH_LABEL = { off: 'msgScreens.flashOff', on: 'msgScreens.flashOn', auto: 'msgScreens.flashAuto' } as const;

const CIRCLE = 'rgba(22,22,26,0.62)';

function RoundButton({ label, onPress, children, size = 46, disabled }: { label: string; onPress: () => void; children: React.ReactNode; size?: number; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}
      style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? 'rgba(60,60,66,0.9)' : CIRCLE, opacity: disabled ? 0.4 : 1 })}>
      {children}
    </Pressable>
  );
}

/** The in-app camera: Photo and Video modes, flash / torch, flip, and the gallery (Android's own photo picker, so
 *  PingUp never needs access to the whole photo library). */
export default function CameraScreen() {
  useStatusBarStyle('light'); // always dark: light status-bar icons while focused
  const { chatId, mode: start } = useLocalSearchParams<{ chatId?: string; mode?: string }>();
  const kit = getCameraKit();
  if (!kit) return <NoCamera />;
  // opened from the Chats tab: no chat yet — "Send to" asks after the photo / video is taken
  return <Camera chatId={chatId || PICK_CHAT} startVideo={start === 'video'} kit={kit} />;
}

function NoCamera() {
  return (
    <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32 }}>
      <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('msgScreens.cameraNeedsUpdate')}</AppText>
      <Pressable onPress={nav.back} accessibilityRole="button"><AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('common.back')}</AppText></Pressable>
    </View>
  );
}

function Camera({ chatId, startVideo, kit }: { chatId: string; startVideo: boolean; kit: NonNullable<ReturnType<typeof getCameraKit>> }) {
  const { CameraView, useCameraPermissions, useMicrophonePermissions } = kit;
  const insets = useSafeAreaInsets();
  const { toast } = useApp();
  const cam = useRef<CameraViewType>(null);
  // Settings › Media upload quality, read once when the camera opens
  const [hdCapture] = useState(() => dataSettings.get().uploadQuality !== 'standard');
  const [camPerm, askCam, getCam] = useCameraPermissions();
  const [micPerm, askMic] = useMicrophonePermissions();
  const micOn = useLatest(micPerm?.granted ?? false);
  const [video, setVideo] = useState(startVideo);
  const [front, setFront] = useState(false);
  const [flash, setFlash] = useState<Flash>('off');
  const [torch, setTorch] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recStart, setRecStart] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const pulse = useAnimatedValue(0);
  /** 0 = no zoom … 1 = the lens's maximum (pinch with two fingers) */
  const [zoom, setZoom] = useState(0);
  const zoomNow = useLatest(zoom);
  /** Photo mode: hold the shutter to record a video (like WhatsApp). `want` = waiting for video mode. */
  const hold = useRef({ want: false, active: false });
  /** mirrors hold.want for rendering (the shutter stays enabled while video mode starts) */
  const [holdWant, setHoldWant] = useState(false);
  /** closed (×, Back) while recording: the unfinished video is dropped */
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => { closed.current = true; };
  }, []);

  useEffect(() => {
    if (camPerm && !camPerm.granted && camPerm.canAskAgain) void withSystemUi(askCam);
  }, [camPerm, askCam]);
  // back from the phone's Settings (after "Open settings"): pick up the new answer
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void getCam().catch(() => {}); });
    return () => sub.remove();
  }, [getCam]);

  const touchDist = (t: readonly { pageX: number; pageY: number }[]) => Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY);
  const pinchResponder = useMemo(() => {
    /** the pinch in progress (only the gesture reads it) */
    const pinch = { dist: 0, start: 0 };
    return PanResponder.create({
    onStartShouldSetPanResponder: (e) => e.nativeEvent.touches.length === 2,
    onMoveShouldSetPanResponder: (e) => e.nativeEvent.touches.length === 2,
    onPanResponderGrant: (e) => {
      const t = e.nativeEvent.touches;
      pinch.dist = t.length === 2 ? touchDist(t) : 0;
      pinch.start = zoomNow();
    },
    onPanResponderMove: (e) => {
      const t = e.nativeEvent.touches;
      if (t.length !== 2) return;
      const d = touchDist(t);
      if (!pinch.dist) { pinch.dist = d; pinch.start = zoomNow(); return; }
      setZoom(pinchZoom(pinch.start, pinch.dist, d));
    },
    });
  }, [zoomNow]);

  // the 00:00 timer and the pulsing record button
  useEffect(() => {
    if (recStart == null) return;
    const t = setInterval(() => setNow(nowMs()), 250);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 650, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 650, useNativeDriver: true }),
    ]));
    loop.start();
    return () => { clearInterval(t); loop.stop(); pulse.setValue(0); };
  }, [recStart, pulse]);

  const recording = recStart != null;
  const elapsed = recording ? Math.max(0, (now - recStart) / 1000) : 0;

  const toPhoto = (photos: { uri: string; width?: number; height?: number; mimeType?: string | null }[]) => {
    setPendingPhotos(chatId, photos.slice(0, MAX_BATCH_PHOTOS).map((p) => ({ uri: p.uri, width: p.width, height: p.height, mimeType: photoMime(p.mimeType ?? undefined) })));
    // from the Chats tab (no chat yet): edit first, then "Send to…"
    nav.replace({ pathname: '/media-preview', params: { chatId } });
  };
  const toVideo = (v: { uri: string; durationSec?: number; width?: number; height?: number }) => {
    setPendingVideo(chatId, v);
    nav.replace({ pathname: '/video-preview', params: { chatId } });
  };

  async function shoot() {
    if (!cam.current || !ready || busy) return;
    setBusy(true);
    try {
      const p = await cam.current.takePictureAsync({ quality: 1, exif: false, shutterSound: true });
      if (p?.uri && !closed.current) toPhoto([{ uri: p.uri, width: p.width, height: p.height, mimeType: 'image/jpeg' }]);
    } catch {
      toast(t('msgScreens.takePhotoFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function record() {
    if (!cam.current || !ready) return;
    if (recording) {
      cam.current.stopRecording();
      return;
    }
    let mic = micPerm?.granted ?? false;
    if (!mic && (micPerm?.canAskAgain ?? true)) {
      mic = (await withSystemUi(askMic)).granted;
      if (mic) await micReady(micOn);
      if (!cam.current || closed.current) return;
    }
    // "Don't allow" chosen for good: the system won't ask again, so point to Settings
    if (!mic) toast(t(micPerm && !micPerm.canAskAgain ? 'msgScreens.noSoundSettings' : 'msgScreens.noSoundAllow'));
    const began = nowMs();
    setRecStart(began);
    setNow(began);
    try {
      const r = await cam.current.recordAsync(hdCapture ? { maxDuration: MAX_RECORD_SEC, maxFileSize: MAX_VIDEO_BYTES } : { maxDuration: MAX_RECORD_SEC });
      if (closed.current) return;
      const secs = (nowMs() - began) / 1000;
      setRecStart(null);
      hold.current.active = false;
      if (r?.uri && secs >= 0.5) toVideo({ uri: r.uri, durationSec: secs });
      else if (r?.uri) toast(t('msgScreens.holdLongerVideo'));
    } catch {
      setRecStart(null);
      hold.current.active = false;
      if (!closed.current) toast(t('msgScreens.recordVideoFailed'));
    }
  }

  /** Photo mode, shutter held: switch to video and start recording as soon as the camera is ready. */
  function startHold() {
    if (video || recording || busy) return;
    hold.current = { want: true, active: false };
    setHoldWant(true);
    setReady(false);
    setVideo(true);
  }
  /** Finger lifted: stop a held recording, or go back to photos if it hadn't started yet. */
  function endHold() {
    if (hold.current.active) {
      hold.current.active = false;
      cam.current?.stopRecording();
    } else if (hold.current.want) {
      hold.current.want = false;
      setHoldWant(false);
      setReady(false);
      setVideo(false);
    }
  }
  useEffect(() => {
    if (!ready || !video || !hold.current.want) return;
    hold.current = { want: false, active: true };
    setHoldWant(false);
    void record();
  }, [ready, video]); // eslint-disable-line react-hooks/exhaustive-deps

  async function openGallery() {
    if (recording) return;
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: MAX_BATCH_PHOTOS, orderedSelection: true, quality: 1, exif: false })).catch(() => null);
    if (!r || r.canceled || !r.assets.length) return;
    const first = r.assets[0];
    if (first.type === 'video') {
      if (r.assets.length > 1) toast(t('msgScreens.videosOneAtATime'));
      return toVideo({ uri: first.uri, durationSec: first.duration ? first.duration / 1000 : undefined, width: first.width, height: first.height });
    }
    const photos = r.assets.filter((a) => a.type !== 'video');
    if (photos.length < r.assets.length) toast(t('msgScreens.videosOneSendingPhotos'));
    toPhoto(photos);
  }

  // swipe up on the handle opens the full gallery
  const swipe = useRef({ y: 0 });

  if (!camPerm) return <View style={{ flex: 1, backgroundColor: '#000' }} />;
  if (!camPerm.granted) {
    // "Don't allow" twice (or "Don't ask again"): Android won't show the prompt any more — only Settings can
    const blocked = !camPerm.canAskAgain;
    return (
      <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32 }}>
        <AppText color="#fff" style={{ textAlign: 'center' }}>
          {t(blocked ? 'msgScreens.cameraBlocked' : 'msgScreens.cameraAsk')}
        </AppText>
        <Pressable onPress={() => (blocked ? openAppSettings() : void withSystemUi(askCam))} accessibilityRole="button" style={{ backgroundColor: colors.accent, borderRadius: 22, paddingHorizontal: 22, minHeight: 44, justifyContent: 'center' }}>
          <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>{t(blocked ? 'msgScreens.openSettings' : 'msgScreens.allowCamera')}</AppText>
        </Pressable>
        <Pressable onPress={nav.back} accessibilityRole="button"><AppText color={colors.textSecondary}>{t('common.notNow')}</AppText></Pressable>
      </View>
    );
  }

  const flashIcon = flash === 'off' ? <ZapOff size={20} color={colors.white} /> : <Zap size={20} color={colors.white} fill={flash === 'on' ? colors.white : 'transparent'} />;
  const recScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] });

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <CameraView
        ref={cam}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        facing={front ? 'front' : 'back'}
        mode={video ? 'video' : 'picture'}
        flash={video ? 'off' : flash}
        enableTorch={video && torch}
        mute={!(micPerm?.granted ?? false)}
        zoom={zoom}
        videoQuality={hdCapture ? HD_RECORD.quality : '720p'}
        videoBitrate={hdCapture ? HD_RECORD.bitrate : undefined}
        onCameraReady={() => setReady(true)}
        onMountError={() => toast(t('msgScreens.cameraStartFailed'))}
      />
      {/* two-finger pinch anywhere on the preview zooms (the buttons sit on top and keep their taps) */}
      <View {...pinchResponder.panHandlers} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
      {zoom > 0.01 ? (
        <Pressable onPress={() => setZoom(0)} accessibilityRole="button" accessibilityLabel={t('msgScreens.resetZoom')}
          style={{ position: 'absolute', alignSelf: 'center', top: insets.top + 70, backgroundColor: CIRCLE, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 13 }} color={colors.white}>{t('msgScreens.zoomPercent', { n: Math.round(zoom * 100) })}</AppText>
        </Pressable>
      ) : null}

      {/* top bar */}
      <View style={{ position: 'absolute', top: insets.top + 12, left: 14, right: 14, flexDirection: 'row', alignItems: 'center' }}>
        <RoundButton label={t('msgScreens.closeCamera')} onPress={() => { closed.current = true; if (recording) cam.current?.stopRecording(); nav.back(); }}><X size={24} color={colors.white} /></RoundButton>
        <View style={{ flex: 1, alignItems: 'center' }}>
          {video ? (
            <View accessibilityLabel={t('msgScreens.recordingTime', { time: clipTime(elapsed) })} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: recording ? colors.danger : CIRCLE, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6 }}>
              {recording ? <Animated.View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.white, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 0.3] }) }} /> : null}
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 15, letterSpacing: 1 }} color={colors.white}>{`${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}`}</AppText>
            </View>
          ) : null}
        </View>
        {video ? (
          <RoundButton label={t(torch ? 'msgScreens.torchOn' : 'msgScreens.torchOff')} onPress={() => setTorch((v) => !v)} disabled={front}>
            {torch ? <Zap size={20} color={colors.white} fill={colors.white} /> : <ZapOff size={20} color={colors.white} />}
          </RoundButton>
        ) : (
          <RoundButton label={t(FLASH_LABEL[flash])} onPress={() => { const n = NEXT_FLASH[flash]; setFlash(n); toast(t(FLASH_LABEL[n])); }}>
            <View>
              {flashIcon}
              {flash === 'auto' ? <AppText style={{ position: 'absolute', right: -7, bottom: -4, fontSize: 9, fontFamily: fonts.bold }} color={colors.white}>A</AppText> : null}
            </View>
          </RoundButton>
        )}
      </View>

      {/* bottom: gallery handle, shutter row, mode switch */}
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: insets.bottom + 14 }}>
        {!video ? (
          <View>
            <View
              onTouchStart={(e) => { swipe.current.y = e.nativeEvent.pageY; }}
              onTouchEnd={(e) => { if (swipe.current.y - e.nativeEvent.pageY > 30) void openGallery(); }}
              style={{ alignItems: 'center', paddingVertical: 6 }}>
              <Pressable onPress={() => void openGallery()} accessibilityRole="button" accessibilityLabel={t('msgScreens.openGallery')} hitSlop={10}>
                <View style={{ width: 26, height: 3, borderRadius: 2, backgroundColor: colors.white, opacity: 0.85 }} />
              </Pressable>
            </View>
          </View>
        ) : (
          <View style={{ alignItems: 'center', paddingVertical: 6, opacity: recording ? 0 : 1 }}>
            <Pressable onPress={() => void openGallery()} disabled={recording} accessibilityRole="button" accessibilityLabel={t('msgScreens.openGallery')} hitSlop={10}>
              <ChevronUp size={22} color={colors.white} />
            </Pressable>
          </View>
        )}

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, marginTop: 14 }}>
          <View style={{ flexDirection: 'row', gap: 14, opacity: recording ? 0 : 1 }}>
            <RoundButton label={t('msgScreens.gallery')} onPress={() => void openGallery()} size={50} disabled={recording}><GalleryIcon size={22} color={colors.white} /></RoundButton>
            <View style={{ width: 50 }} />
          </View>
          {/* one shutter for both modes, so a held press survives the switch to video mode */}
          <Pressable
            onPress={() => { if (hold.current.active || hold.current.want) return; if (video) void record(); else void shoot(); }}
            onLongPress={video ? undefined : startHold}
            delayLongPress={350}
            onPressOut={endHold}
            disabled={video ? !ready && !holdWant : !ready || busy}
            accessibilityRole="button"
            accessibilityLabel={t(video ? (recording ? 'msgScreens.stopRecording' : 'msgScreens.recordVideo') : 'msgScreens.takePhoto')}
            accessibilityHint={video ? undefined : t('msgScreens.holdToRecord')}
            style={{ width: 80, height: 80, borderRadius: 40, borderWidth: 4, borderColor: colors.white, alignItems: 'center', justifyContent: 'center' }}>
            {({ pressed }) => (video ? (
              recording ? (
                <Animated.View style={{ width: 30, height: 30, borderRadius: 7, backgroundColor: colors.danger, transform: [{ scale: recScale }] }} />
              ) : (
                <View style={{ width: 62, height: 62, borderRadius: 31, backgroundColor: colors.danger }} />
              )
            ) : <View style={{ width: pressed ? 58 : 64, height: pressed ? 58 : 64, borderRadius: 32, backgroundColor: colors.white }} />)}
          </Pressable>
          <View style={{ width: 114, alignItems: 'flex-end' }}>
            <RoundButton label={t(front ? 'msgScreens.switchToBack' : 'msgScreens.switchToFront')} onPress={() => { setFront((f) => !f); setTorch(false); setZoom(0); }} size={50} disabled={recording}>
              <RefreshCcw size={22} color={colors.white} />
            </RoundButton>
          </View>
        </View>

        {!video && !recording ? <AppText variant="caption" color="rgba(255,255,255,0.8)" style={{ textAlign: 'center', marginTop: 10 }}>{t('msgScreens.holdForVideo')}</AppText> : null}
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: video ? 22 : 10, opacity: recording ? 0 : 1 }}>
          {(['video', 'photo'] as const).map((k) => {
            const on = (k === 'video') === video;
            return (
              <Pressable key={k} disabled={recording} onPress={() => { setVideo(k === 'video'); setReady(false); }} accessibilityRole="tab" accessibilityState={{ selected: on }}
                style={{ paddingHorizontal: 22, paddingVertical: 9, borderRadius: 20, backgroundColor: on ? 'rgba(60,60,66,0.85)' : 'transparent' }}>
                <AppText style={{ fontFamily: on ? fonts.semibold : fonts.medium, fontSize: 16 }} color={on ? colors.white : colors.textSecondary}>{k === 'video' ? t('common.video') : t('common.photo')}</AppText>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}
