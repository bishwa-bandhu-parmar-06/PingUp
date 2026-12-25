import React, { useEffect, useRef, useState } from 'react';
import { Animated, AppState, Pressable, View, useAnimatedValue } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ChevronUp, Image as GalleryIcon, RefreshCcw, X, Zap, ZapOff } from 'lucide-react-native';
import type { CameraView as CameraViewType } from 'expo-camera';
import { AppText } from '@/components/AppText';
import { useLatest } from '@/components/editor/EditCanvas';
import { t } from '@/i18n';
import { micReady } from '@/lib/micReady';
import { openAppSettings } from '@/lib/appPermissions';
import { photoMime } from '@/lib/pendingMedia';
import { nowMs } from '@/lib/time';
import { getCameraKit, getTrimmer } from '@/lib/videoKit';
import { MAX_VIDEO_BYTES } from '@/lib/videoMath';
import { useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { colors, fonts } from '@/theme';

/** Longest video the status camera records; a gallery video may be a little longer (server: 90 s). */
export const MAX_STATUS_RECORD_SEC = 60;
export const MAX_STATUS_VIDEO_SEC = 90;
/** Status videos are capped at MAX_VIDEO_BYTES (32 MB) when they're posted (video-preview checks it): the camera
 *  stops a little under that so a recording is never refused afterwards. */
const MAX_FILE_BYTES = MAX_VIDEO_BYTES - 2 * 1024 * 1024;
const MB = 1024 * 1024;
const CIRCLE = 'rgba(22,22,26,0.62)';

export interface CapturedPhoto { uri: string; mimeType: string }
export interface CapturedVideo { uri: string; mimeType: string; durationSec?: number }

const videoMime = (m?: string | null) => (m && /^video\/(mp4|quicktime)$/.test(m) ? m : 'video/mp4');

function Round({ label, onPress, children, size = 46, disabled }: { label: string; onPress: () => void; children: React.ReactNode; size?: number; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}
      style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? 'rgba(60,60,66,0.9)' : CIRCLE, opacity: disabled ? 0.4 : 1 })}>
      {children}
    </Pressable>
  );
}

/** The status composer's camera (Photo / Video modes), drawn over a rounded preview. */
export function StatusCamera(props: { video: boolean; onPhoto: (p: CapturedPhoto) => void; onVideo: (v: CapturedVideo) => void; onClose: () => void; onRecording: (on: boolean) => void }) {
  const kit = getCameraKit();
  if (!kit) return <NoCamera {...props} />;
  return <Camera {...props} kit={kit} />;
}

/** Older builds without expo-camera: the system camera / gallery instead. */
function NoCamera({ video, onPhoto, onVideo, onClose }: { video: boolean; onPhoto: (p: CapturedPhoto) => void; onVideo: (v: CapturedVideo) => void; onClose: () => void }) {
  const { toast } = useApp();
  async function open(source: 'camera' | 'gallery') {
    // the gallery is Android's own photo picker: it needs no permission
    const perm = source === 'camera' ? await withSystemUi(() => ImagePicker.requestCameraPermissionsAsync()) : null;
    if (perm && !perm.granted) {
      // blocked for good: Android won't ask again, so open the app's settings page instead
      if (!perm.canAskAgain) {
        toast(t('status.turnOnCamera'));
        return openAppSettings();
      }
      return toast(t('status.allowCameraPhoto'));
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: [video ? 'videos' : 'images'], quality: 0.8, exif: false, videoMaxDuration: MAX_STATUS_RECORD_SEC };
    const r = await withSystemUi(() => (source === 'camera' ? ImagePicker.launchCameraAsync(opts) : ImagePicker.launchImageLibraryAsync(opts))).catch(() => null);
    if (!r) return toast(source === 'camera' ? t('status.couldntOpenCamera') : t('status.couldntOpenGallery'));
    const a = r.canceled ? undefined : r.assets[0];
    if (!a) return;
    if (a.type === 'video') onVideo({ uri: a.uri, mimeType: videoMime(a.mimeType), durationSec: a.duration ? a.duration / 1000 : undefined });
    else onPhoto({ uri: a.uri, mimeType: photoMime(a.mimeType) });
  }
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 }}>
      <View style={{ position: 'absolute', top: 12, left: 14 }}><Round label={t('common.close')} onPress={onClose}><X size={24} color={colors.white} /></Round></View>
      <Pressable onPress={() => void open('camera')} accessibilityRole="button" style={{ backgroundColor: colors.accent, borderRadius: 24, paddingHorizontal: 22, paddingVertical: 12 }}>
        <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>{video ? t('status.recordAVideo') : t('status.takeAPhoto')}</AppText>
      </Pressable>
      <Pressable onPress={() => void open('gallery')} accessibilityRole="button" style={{ paddingHorizontal: 22, paddingVertical: 12 }}>
        <AppText color={colors.white}>{t('status.chooseFromGallery')}</AppText>
      </Pressable>
    </View>
  );
}

function Camera({ video, onPhoto, onVideo, onClose, onRecording, kit }: { video: boolean; onPhoto: (p: CapturedPhoto) => void; onVideo: (v: CapturedVideo) => void; onClose: () => void; onRecording: (on: boolean) => void; kit: NonNullable<ReturnType<typeof getCameraKit>> }) {
  const { CameraView, useCameraPermissions, useMicrophonePermissions } = kit;
  const { toast } = useApp();
  const cam = useRef<CameraViewType>(null);
  const [camPerm, askCam, getCam] = useCameraPermissions();
  const [micPerm, askMic] = useMicrophonePermissions();
  const micOn = useLatest(micPerm?.granted ?? false);
  const [front, setFront] = useState(false);
  const [flash, setFlash] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recStart, setRecStart] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const pulse = useAnimatedValue(0);
  /** closed (×, Back, another mode) while recording: the unfinished video is dropped */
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

  // the 00:00 timer and the pulsing dot while recording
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
  const mmss = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}`;

  async function shoot() {
    if (!cam.current || !ready || busy) return;
    setBusy(true);
    try {
      const p = await cam.current.takePictureAsync({ quality: 0.85, exif: false, shutterSound: true });
      if (p?.uri && !closed.current) onPhoto({ uri: p.uri, mimeType: 'image/jpeg' });
    } catch {
      toast(t('status.couldntTakePhoto'));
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
    if (!mic) toast(micPerm && !micPerm.canAskAgain ? t('status.recNoSoundSettings') : t('status.recNoSoundAllow'));
    const began = nowMs();
    setRecStart(began);
    setNow(began);
    onRecording(true);
    try {
      const r = await cam.current.recordAsync({ maxDuration: MAX_STATUS_RECORD_SEC, maxFileSize: MAX_FILE_BYTES });
      if (closed.current) return;
      const secs = (nowMs() - began) / 1000;
      if (r?.uri && secs >= 0.8) onVideo({ uri: r.uri, mimeType: 'video/mp4', durationSec: Math.min(secs, MAX_STATUS_RECORD_SEC) });
      else if (r?.uri) toast(t('status.holdLonger'));
    } catch {
      if (!closed.current) toast(t('status.couldntRecord'));
    } finally {
      setRecStart(null);
      onRecording(false);
    }
  }

  async function openGallery() {
    if (recording) return;
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: [video ? 'videos' : 'images'], quality: 0.85, exif: false })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (!a) return;
    if (a.type === 'video') {
      const secs = a.duration ? a.duration / 1000 : undefined;
      // longer videos are fine when this build can trim (the editor picks the part); otherwise ≤ 90 s
      if (!getTrimmer() && secs && secs > MAX_STATUS_VIDEO_SEC + 0.5) return toast(t('status.pickVideoUpTo', { count: MAX_STATUS_VIDEO_SEC }));
      if (!getTrimmer() && a.fileSize && a.fileSize > MAX_VIDEO_BYTES) return toast(t('status.videoTooBig', { count: Math.round(MAX_VIDEO_BYTES / MB) }));
      onVideo({ uri: a.uri, mimeType: videoMime(a.mimeType), durationSec: secs });
    } else {
      onPhoto({ uri: a.uri, mimeType: photoMime(a.mimeType) });
    }
  }

  const close = () => {
    closed.current = true;
    if (recording) cam.current?.stopRecording();
    onClose();
    // still here ("Keep editing"): the camera works again
    setTimeout(() => { if (cam.current) closed.current = false; }, 1500);
  };

  if (!camPerm) return <View style={{ flex: 1, backgroundColor: '#000' }} />;
  if (!camPerm.granted) {
    // "Don't allow" for good: the system prompt won't show again — only Settings can turn it on
    const blocked = !camPerm.canAskAgain;
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32 }}>
        <View style={{ position: 'absolute', top: 12, left: 14 }}><Round label={t('common.close')} onPress={onClose}><X size={24} color={colors.white} /></Round></View>
        <AppText color={colors.white} style={{ textAlign: 'center' }}>
          {blocked ? t('status.cameraBlocked') : t('status.cameraAsk')}
        </AppText>
        <Pressable onPress={() => (blocked ? openAppSettings() : void withSystemUi(askCam))} accessibilityRole="button" style={{ backgroundColor: colors.accent, borderRadius: 22, paddingHorizontal: 22, minHeight: 44, justifyContent: 'center' }}>
          <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>{blocked ? t('status.openSettings') : t('status.allowCamera')}</AppText>
        </Pressable>
        <Pressable onPress={() => void openGallery()} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}><AppText color="rgba(255,255,255,0.75)">{t('status.chooseFromGallery')}</AppText></Pressable>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, borderRadius: 18, overflow: 'hidden', backgroundColor: '#111' }}>
      <CameraView
        ref={cam}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        facing={front ? 'front' : 'back'}
        mode={video ? 'video' : 'picture'}
        flash={video ? 'off' : flash ? 'on' : 'off'}
        enableTorch={video && flash && !front}
        mute={!(micPerm?.granted ?? false)}
        videoQuality="720p"
        onCameraReady={() => setReady(true)}
        onMountError={() => toast(t('status.couldntStartCamera'))}
      />

      {/* top: × · 00:00 (video) · flash */}
      <View style={{ position: 'absolute', top: 12, left: 14, right: 14, flexDirection: 'row', alignItems: 'center' }}>
        <Round label={t('common.close')} onPress={close}><X size={24} color={colors.white} /></Round>
        <View style={{ flex: 1, alignItems: 'center' }}>
          {video ? (
            <View accessibilityLabel={t('status.recordingTime', { time: mmss })} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: recording ? colors.danger : CIRCLE, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6 }}>
              {recording ? <Animated.View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.white, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 0.3] }) }} /> : null}
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 15, letterSpacing: 1 }} color={colors.white}>{mmss}</AppText>
            </View>
          ) : null}
        </View>
        <Round label={flash ? (video ? t('status.torchOn') : t('status.flashOn')) : video ? t('status.torchOff') : t('status.flashOff')} onPress={() => setFlash((f) => !f)} disabled={video && front}>
          {flash ? <Zap size={20} color={colors.white} fill={colors.white} /> : <ZapOff size={20} color={colors.white} />}
        </Round>
      </View>

      {/* bottom: ⌃ gallery · shutter · flip */}
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 18 }}>
        <View style={{ alignItems: 'center', paddingBottom: 8, opacity: recording ? 0 : 1 }}>
          <Pressable onPress={() => void openGallery()} disabled={recording} accessibilityRole="button" accessibilityLabel={t('status.openGallery')} hitSlop={12}>
            <ChevronUp size={22} color={colors.white} />
          </Pressable>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18 }}>
          <View style={{ opacity: recording ? 0 : 1 }}>
            <Round label={t('status.gallery')} onPress={() => void openGallery()} size={52} disabled={recording}><GalleryIcon size={23} color={colors.white} /></Round>
          </View>
          {video ? (
            <Pressable onPress={() => void record()} disabled={!ready} accessibilityRole="button" accessibilityLabel={recording ? t('status.stopRecording') : t('status.recordVideo')}
              style={{ width: 82, height: 82, borderRadius: 41, borderWidth: 4, borderColor: colors.white, alignItems: 'center', justifyContent: 'center' }}>
              {recording ? (
                <View style={{ width: 30, height: 30, borderRadius: 7, backgroundColor: colors.danger }} />
              ) : (
                <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: colors.white }} />
              )}
            </Pressable>
          ) : (
            <Pressable onPress={() => void shoot()} disabled={!ready || busy} accessibilityRole="button" accessibilityLabel={t('status.takePhoto')}
              style={{ width: 82, height: 82, borderRadius: 41, borderWidth: 4, borderColor: colors.white, alignItems: 'center', justifyContent: 'center' }}>
              {({ pressed }) => <View style={{ width: pressed ? 58 : 64, height: pressed ? 58 : 64, borderRadius: 32, backgroundColor: colors.white }} />}
            </Pressable>
          )}
          <View style={{ opacity: recording ? 0 : 1 }}>
            <Round label={front ? t('status.switchBack') : t('status.switchFront')} onPress={() => setFront((f) => !f)} size={52} disabled={recording}>
              <RefreshCcw size={22} color={colors.white} />
            </Round>
          </View>
        </View>
      </View>
    </View>
  );
}
