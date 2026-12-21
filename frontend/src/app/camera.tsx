import React, { useEffect, useRef, useState } from 'react';
import { Animated, FlatList, Image, Pressable, View, useAnimatedValue } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { AssetField, getPermissionsAsync, MediaType, Query, requestPermissionsAsync } from 'expo-media-library';
import { ChevronUp, Image as GalleryIcon, RefreshCcw, Wand2, X, Zap, ZapOff } from 'lucide-react-native';
import type { CameraView as CameraViewType } from 'expo-camera';
import { AppText } from '@/components/AppText';
import { nav } from '@/lib/nav';
import { photoMime, PICK_CHAT, setPendingPhotos, setPendingVideo } from '@/lib/pendingMedia';
import { nowMs } from '@/lib/time';
import { getCameraKit } from '@/lib/videoKit';
import { clipTime } from '@/lib/videoMath';
import { MAX_BATCH_PHOTOS, useApp } from '@/store/AppStore';
import { usePrivacy } from '@/lib/privacySettings';
import { colors, fonts } from '@/theme';

/** Longest video the camera records in one go. */
const MAX_RECORD_SEC = 5 * 60;
type Flash = 'off' | 'on' | 'auto';
const NEXT_FLASH: Record<Flash, Flash> = { off: 'auto', auto: 'on', on: 'off' };
interface Recent { id: string; uri: string; video: boolean; durationSec?: number; width: number; height: number }

const CIRCLE = 'rgba(22,22,26,0.62)';

function RoundButton({ label, onPress, children, size = 46, disabled }: { label: string; onPress: () => void; children: React.ReactNode; size?: number; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}
      style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? 'rgba(60,60,66,0.9)' : CIRCLE, opacity: disabled ? 0.4 : 1 })}>
      {children}
    </Pressable>
  );
}

/**
 * The in-app camera: Photo and Video modes, flash / torch, flip, the recent-photos strip and the
 * gallery. A photo goes to the photo editor, a video to the trim preview; both then send encrypted.
 */
export default function CameraScreen() {
  const { chatId, mode: start } = useLocalSearchParams<{ chatId?: string; mode?: string }>();
  const kit = getCameraKit();
  if (!kit) return <NoCamera />;
  // opened from the Chats tab: no chat yet — "Send to" asks after the photo / video is taken
  return <Camera chatId={chatId || PICK_CHAT} startVideo={start === 'video'} kit={kit} />;
}

function NoCamera() {
  return (
    <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32 }}>
      <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>The camera needs the latest version of PingUp. Update the app to take photos and videos here.</AppText>
      <Pressable onPress={nav.back} accessibilityRole="button"><AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>Back</AppText></Pressable>
    </View>
  );
}

function Camera({ chatId, startVideo, kit }: { chatId: string; startVideo: boolean; kit: NonNullable<ReturnType<typeof getCameraKit>> }) {
  const { CameraView, useCameraPermissions, useMicrophonePermissions } = kit;
  const insets = useSafeAreaInsets();
  const { toast } = useApp();
  const { cameraEffects } = usePrivacy();
  const cam = useRef<CameraViewType>(null);
  const [camPerm, askCam] = useCameraPermissions();
  const [micPerm, askMic] = useMicrophonePermissions();
  const [video, setVideo] = useState(startVideo);
  const [front, setFront] = useState(false);
  const [flash, setFlash] = useState<Flash>('off');
  const [torch, setTorch] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recStart, setRecStart] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [recent, setRecent] = useState<Recent[] | null>(null);
  const [libAsked, setLibAsked] = useState<'unknown' | 'granted' | 'denied'>('unknown');
  const pulse = useAnimatedValue(0);

  useEffect(() => {
    if (camPerm && !camPerm.granted && camPerm.canAskAgain) void askCam();
  }, [camPerm, askCam]);

  // the recent strip: only when photo access was already given (it is asked from the strip itself)
  useEffect(() => {
    let live = true;
    void getPermissionsAsync(false, ['photo', 'video']).then((p) => {
      if (!live) return;
      setLibAsked(p.granted ? 'granted' : 'denied');
    }).catch(() => live && setLibAsked('denied'));
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (libAsked !== 'granted') return;
    let live = true;
    void loadRecent().then((r) => live && setRecent(r));
    return () => { live = false; };
  }, [libAsked]);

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
      if (p?.uri) toPhoto([{ uri: p.uri, width: p.width, height: p.height, mimeType: 'image/jpeg' }]);
    } catch {
      toast('Couldn’t take the photo');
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
    if (!mic && (micPerm?.canAskAgain ?? true)) mic = (await askMic()).granted;
    if (!mic) toast('Recording without sound — allow the microphone to record audio');
    const began = nowMs();
    setRecStart(began);
    setNow(began);
    try {
      const r = await cam.current.recordAsync({ maxDuration: MAX_RECORD_SEC });
      const secs = (nowMs() - began) / 1000;
      setRecStart(null);
      if (r?.uri && secs >= 0.5) toVideo({ uri: r.uri, durationSec: secs });
      else if (r?.uri) toast('Hold on a little longer to record a video');
    } catch {
      setRecStart(null);
      toast('Couldn’t record the video');
    }
  }

  async function openGallery() {
    if (recording) return;
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: MAX_BATCH_PHOTOS, orderedSelection: true, quality: 1, exif: false }).catch(() => null);
    if (!r || r.canceled || !r.assets.length) return;
    const first = r.assets[0];
    if (first.type === 'video') {
      if (r.assets.length > 1) toast('Videos are sent one at a time');
      return toVideo({ uri: first.uri, durationSec: first.duration ? first.duration / 1000 : undefined, width: first.width, height: first.height });
    }
    const photos = r.assets.filter((a) => a.type !== 'video');
    if (photos.length < r.assets.length) toast('Videos are sent one at a time — sending the photos');
    toPhoto(photos);
  }

  async function allowRecent() {
    const p = await requestPermissionsAsync(false, ['photo', 'video']).catch(() => null);
    if (p?.granted) setLibAsked('granted');
    else {
      toast('Recent photos stay hidden — the gallery button still works');
      setLibAsked('denied');
    }
  }

  function pickRecent(x: Recent) {
    if (x.video) toVideo({ uri: x.uri, durationSec: x.durationSec, width: x.width, height: x.height });
    else toPhoto([{ uri: x.uri, width: x.width, height: x.height }]);
  }

  // swipe up on the handle opens the full gallery
  const swipe = useRef({ y: 0 });

  if (!camPerm) return <View style={{ flex: 1, backgroundColor: '#000' }} />;
  if (!camPerm.granted) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32 }}>
        <AppText color={colors.text} style={{ textAlign: 'center' }}>Allow PingUp to use the camera to take photos and videos.</AppText>
        <Pressable onPress={() => void askCam()} accessibilityRole="button" style={{ backgroundColor: colors.accent, borderRadius: 22, paddingHorizontal: 22, paddingVertical: 10 }}>
          <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>Allow camera</AppText>
        </Pressable>
        <Pressable onPress={nav.back} accessibilityRole="button"><AppText color={colors.textSecondary}>Not now</AppText></Pressable>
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
        videoQuality="720p"
        onCameraReady={() => setReady(true)}
        onMountError={() => toast('Couldn’t start the camera')}
      />

      {/* top bar */}
      <View style={{ position: 'absolute', top: insets.top + 12, left: 14, right: 14, flexDirection: 'row', alignItems: 'center' }}>
        <RoundButton label="Close camera" onPress={() => { if (recording) cam.current?.stopRecording(); nav.back(); }}><X size={24} color={colors.white} /></RoundButton>
        <View style={{ flex: 1, alignItems: 'center' }}>
          {video ? (
            <View accessibilityLabel={`Recording time ${clipTime(elapsed)}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: recording ? colors.danger : CIRCLE, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6 }}>
              {recording ? <Animated.View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.white, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 0.3] }) }} /> : null}
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 15, letterSpacing: 1 }} color={colors.white}>{`${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}`}</AppText>
            </View>
          ) : null}
        </View>
        {video ? (
          <RoundButton label={torch ? 'Torch on' : 'Torch off'} onPress={() => setTorch((t) => !t)} disabled={front}>
            {torch ? <Zap size={20} color={colors.white} fill={colors.white} /> : <ZapOff size={20} color={colors.white} />}
          </RoundButton>
        ) : (
          <RoundButton label={`Flash ${flash}`} onPress={() => { const n = NEXT_FLASH[flash]; setFlash(n); toast(`Flash ${n}`); }}>
            <View>
              {flashIcon}
              {flash === 'auto' ? <AppText style={{ position: 'absolute', right: -7, bottom: -4, fontSize: 9, fontFamily: fonts.bold }} color={colors.white}>A</AppText> : null}
            </View>
          </RoundButton>
        )}
      </View>

      {/* bottom: recent strip (photo mode), shutter row, mode switch */}
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: insets.bottom + 14 }}>
        {!video ? (
          <View>
            <View
              onTouchStart={(e) => { swipe.current.y = e.nativeEvent.pageY; }}
              onTouchEnd={(e) => { if (swipe.current.y - e.nativeEvent.pageY > 30) void openGallery(); }}
              style={{ alignItems: 'center', paddingVertical: 6 }}>
              <Pressable onPress={() => void openGallery()} accessibilityRole="button" accessibilityLabel="Open gallery" hitSlop={10}>
                <View style={{ width: 26, height: 3, borderRadius: 2, backgroundColor: colors.white, opacity: 0.85 }} />
              </Pressable>
            </View>
            {libAsked === 'granted' && recent?.length ? (
              <FlatList
                horizontal
                data={recent}
                keyExtractor={(x) => x.id}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 2 }}
                renderItem={({ item }) => (
                  <Pressable onPress={() => pickRecent(item)} accessibilityRole="button" accessibilityLabel={item.video ? `Recent video, ${clipTime(item.durationSec ?? 0)}` : 'Recent photo'}>
                    <Image source={{ uri: item.uri }} style={{ width: 76, height: 76, backgroundColor: colors.raised }} resizeMode="cover" />
                    {item.video ? <AppText style={{ position: 'absolute', left: 5, bottom: 3, fontSize: 11 }} color={colors.white}>{clipTime(item.durationSec ?? 0)}</AppText> : null}
                  </Pressable>
                )}
              />
            ) : libAsked === 'denied' ? (
              <View style={{ alignItems: 'center', paddingVertical: 6 }}>
                <Pressable onPress={() => void allowRecent()} accessibilityRole="button" style={{ backgroundColor: CIRCLE, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 7 }}>
                  <AppText style={{ fontSize: 13 }} color={colors.white}>Show recent photos</AppText>
                </Pressable>
              </View>
            ) : null}
          </View>
        ) : (
          <View style={{ alignItems: 'center', paddingVertical: 6, opacity: recording ? 0 : 1 }}>
            <Pressable onPress={() => void openGallery()} disabled={recording} accessibilityRole="button" accessibilityLabel="Open gallery" hitSlop={10}>
              <ChevronUp size={22} color={colors.white} />
            </Pressable>
          </View>
        )}

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, marginTop: 14 }}>
          <View style={{ flexDirection: 'row', gap: 14, opacity: recording ? 0 : 1 }}>
            <RoundButton label="Gallery" onPress={() => void openGallery()} size={50} disabled={recording}><GalleryIcon size={22} color={colors.white} /></RoundButton>
            {/* Settings › Privacy › Allow camera effects: off hides the button */}
            {cameraEffects ? <RoundButton label="Effects" onPress={() => toast('Effects are coming soon')} size={50} disabled={recording}><Wand2 size={21} color={colors.white} /></RoundButton> : <View style={{ width: 50 }} />}
          </View>
          {video ? (
            <Pressable onPress={() => void record()} disabled={!ready} accessibilityRole="button" accessibilityLabel={recording ? 'Stop recording' : 'Record video'}
              style={{ width: 80, height: 80, borderRadius: 40, borderWidth: 4, borderColor: colors.white, alignItems: 'center', justifyContent: 'center' }}>
              {recording ? (
                <Animated.View style={{ width: 30, height: 30, borderRadius: 7, backgroundColor: colors.danger, transform: [{ scale: recScale }] }} />
              ) : (
                <View style={{ width: 62, height: 62, borderRadius: 31, backgroundColor: colors.danger }} />
              )}
            </Pressable>
          ) : (
            <Pressable onPress={() => void shoot()} disabled={!ready || busy} accessibilityRole="button" accessibilityLabel="Take photo"
              style={{ width: 80, height: 80, borderRadius: 40, borderWidth: 4, borderColor: colors.white, alignItems: 'center', justifyContent: 'center' }}>
              {({ pressed }) => <View style={{ width: pressed ? 58 : 64, height: pressed ? 58 : 64, borderRadius: 32, backgroundColor: colors.white }} />}
            </Pressable>
          )}
          <View style={{ width: 114, alignItems: 'flex-end' }}>
            <RoundButton label={front ? 'Switch to back camera' : 'Switch to front camera'} onPress={() => { setFront((f) => !f); setTorch(false); }} size={50} disabled={recording}>
              <RefreshCcw size={22} color={colors.white} />
            </RoundButton>
          </View>
        </View>

        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: 22, opacity: recording ? 0 : 1 }}>
          {(['video', 'photo'] as const).map((k) => {
            const on = (k === 'video') === video;
            return (
              <Pressable key={k} disabled={recording} onPress={() => { setVideo(k === 'video'); setReady(false); }} accessibilityRole="tab" accessibilityState={{ selected: on }}
                style={{ paddingHorizontal: 22, paddingVertical: 9, borderRadius: 20, backgroundColor: on ? 'rgba(60,60,66,0.85)' : 'transparent' }}>
                <AppText style={{ fontFamily: on ? fonts.semibold : fonts.medium, fontSize: 16 }} color={on ? colors.white : colors.textSecondary}>{k === 'video' ? 'Video' : 'Photo'}</AppText>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}

/** The 30 newest photos and videos on the phone (needs photo access). */
async function loadRecent(): Promise<Recent[]> {
  try {
    const assets = await new Query()
      .within(AssetField.MEDIA_TYPE, [MediaType.IMAGE, MediaType.VIDEO])
      .orderBy({ key: AssetField.CREATION_TIME, ascending: false })
      .limit(30)
      .exe();
    const rows = await Promise.all(assets.map(async (a): Promise<Recent | null> => {
      try {
        const [uri, type, duration, width, height] = await Promise.all([a.getUri(), a.getMediaType(), a.getDuration(), a.getWidth(), a.getHeight()]);
        const video = type === MediaType.VIDEO;
        return { id: a.id, uri, video, durationSec: video ? duration ?? undefined : undefined, width, height };
      } catch {
        return null;
      }
    }));
    return rows.filter((r): r is Recent => !!r);
  } catch {
    return [];
  }
}
