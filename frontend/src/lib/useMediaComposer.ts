import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import type { ChatId } from '@/data/types';
import { MAX_ENCRYPTED_MEDIA_BYTES } from '@/lib/e2ee/media';
import { nav } from '@/lib/nav';
import { photoMime, setPendingPhotos, setPendingVideo } from '@/lib/pendingMedia';
import { canUseVideo } from '@/lib/videoKit';
import { MAX_BATCH_PHOTOS, useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { t } from '@/i18n';

const MIN_VOICE_MS = 700;

/** Photos (camera / gallery) and voice notes for a chat. Works in Expo Go: expo-image-picker and expo-audio are
 *  bundled there. Files go through the store's sendMedia (upload + offline queue). */
const DOC_TYPES = [
  'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain', 'application/zip',
] as const;

export function useMediaComposer(chatId: ChatId | undefined) {
  const { sendMedia, toast } = useApp();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const rec = useAudioRecorderState(recorder, 250);
  const [busy, setBusy] = useState(false);
  /** a voice note stopped for review: listen, then send or delete (also where a recording goes when you leave the chat) */
  const [draft, setDraft] = useState<{ uri: string; ms: number } | null>(null);
  /** the latest recorder state, for cleanups that run after React state is gone */
  const live = useRef({ recording: false, ms: 0 });
  useEffect(() => { live.current = { recording: rec.isRecording, ms: rec.durationMillis }; }, [rec.isRecording, rec.durationMillis]);
  /** a start still waiting for the mic permission / recorder; a stop meanwhile waits for it */
  const starting = useRef<Promise<void> | null>(null);

  /** Documents the server accepts (PDF, Office, text, zip; ≤32 MB, the encryption cap) — copied to the cache first, then into PingUp/Media/Sent. */
  async function pickDocument() {
    if (!chatId || busy) return;
    setBusy(true);
    try {
      const r = await withSystemUi(() => DocumentPicker.getDocumentAsync({ type: [...DOC_TYPES], copyToCacheDirectory: true, multiple: false }));
      const a = r.canceled ? undefined : r.assets[0];
      if (!a) return;
      const mimeType = a.mimeType && DOC_TYPES.includes(a.mimeType as (typeof DOC_TYPES)[number]) ? a.mimeType : undefined;
      if (!mimeType) return toast(t('msgScreens.docTypes'));
      // the phone encrypts the whole file in memory before upload: bigger files would fail after sending
      if (a.size && a.size > MAX_ENCRYPTED_MEDIA_BYTES) return toast(t('msgScreens.docMaxSize', { size: MAX_ENCRYPTED_MEDIA_BYTES / (1024 * 1024) }));
      sendMedia(chatId, { kind: 'document', uri: a.uri, mimeType, fileName: a.name });
    } catch {
      toast(t('msgScreens.fileOpenFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function pickImage(source: 'camera' | 'gallery') {
    if (!chatId || busy) return;
    // this build has the in-app camera (photo + video): it asks for the camera itself
    if (source === 'camera' && canUseVideo()) {
      nav.push({ pathname: '/camera', params: { chatId } });
      return;
    }
    const videos = canUseVideo();
    setBusy(true);
    try {
      // the gallery is Android's own photo picker: it needs no permission
      const perm = source === 'camera' ? await withSystemUi(() => ImagePicker.requestCameraPermissionsAsync()) : null;
      if (perm && !perm.granted) {
        toast(t('msgScreens.allowCameraPhoto'));
        return;
      }
      // full quality from the picker: PingUp resizes + compresses once, after the preview (or keeps HD)
      const r = source === 'camera'
        ? await withSystemUi(() => ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false }))
        : await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: videos ? ['images', 'videos'] : ['images'], quality: 1, exif: false, allowsMultipleSelection: true, selectionLimit: MAX_BATCH_PHOTOS, orderedSelection: true }));
      if (r.canceled || !r.assets.length) return;
      const first = r.assets[0];
      if (first.type === 'video') {
        if (r.assets.length > 1) toast(t('msgScreens.videosOneAtATime'));
        setPendingVideo(chatId, { uri: first.uri, durationSec: first.duration ? first.duration / 1000 : undefined, width: first.width, height: first.height, size: first.fileSize });
        nav.push({ pathname: '/video-preview', params: { chatId } });
        return;
      }
      const photos = r.assets.filter((a) => a.type !== 'video');
      if (photos.length < r.assets.length) toast(t('msgScreens.videosOneSendingPhotos'));
      // WhatsApp-style preview: swipe, remove, caption, HD, then send all
      setPendingPhotos(chatId, photos.map((a) => ({ uri: a.uri, width: a.width, height: a.height, mimeType: photoMime(a.mimeType) })));
      nav.push({ pathname: '/media-preview', params: { chatId } });
    } catch {
      toast(t('msgScreens.pickerFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function startRecording() {
    if (!chatId || rec.isRecording || starting.current) return;
    if (draft) setDraft(null);
    const run = (async () => {
      const perm = await withSystemUi(() => requestRecordingPermissionsAsync());
      if (!perm.granted) {
        toast(t('msgScreens.allowMicVoice'));
        return;
      }
      try {
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await recorder.prepareToRecordAsync();
        recorder.record();
        live.current = { recording: true, ms: 0 };
      } catch {
        // a recorder left prepared can't be prepared again
        await recorder.stop().catch(() => {});
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
        toast(t('msgScreens.recordFailed'));
      }
    })();
    starting.current = run;
    try {
      await run;
    } finally {
      starting.current = null;
    }
  }

  /** send · review (stop and keep it to listen to first) · cancel (thrown away) */
  async function finish(mode: 'send' | 'review' | 'cancel') {
    // released before the recorder had started (hold-to-record): let it start, then stop it
    if (starting.current) await starting.current.catch(() => {});
    if (!live.current.recording) return;
    const ms = Math.max(live.current.ms, rec.durationMillis);
    live.current = { recording: false, ms: 0 };
    try {
      await recorder.stop();
    } catch {
      // already stopped (a second tap / a stale recorder state): nothing to stop or send
      return;
    } finally {
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    }
    if (mode === 'cancel' || !chatId) return;
    const uri = recorder.uri;
    if (!uri || ms < MIN_VOICE_MS) {
      toast(t('msgScreens.holdLonger'));
      return;
    }
    if (mode === 'review') setDraft({ uri, ms });
    else sendMedia(chatId, { kind: 'voice', uri, mimeType: 'audio/mp4', durationSec: ms / 1000 });
  }

  // leaving the chat for another screen: the recording stops and waits for review (nothing is lost or sent)
  useFocusEffect(useCallback(() => () => {
    if (live.current.recording) finish('review').catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []));
  // the chat closed: the mic is released, the half-made note dropped
  useEffect(() => () => {
    if (!live.current.recording) return;
    live.current = { recording: false, ms: 0 };
    void Promise.resolve().then(() => recorder.stop()).catch(() => {})
      .finally(() => setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    pickImage,
    pickDocument,
    startRecording,
    stopAndSend: () => finish('send'),
    cancelRecording: () => finish('cancel'),
    /** stop and keep it to listen to before sending */
    stopForReview: () => finish('review'),
    draft,
    sendDraft: () => {
      if (!draft || !chatId) return;
      sendMedia(chatId, { kind: 'voice', uri: draft.uri, mimeType: 'audio/mp4', durationSec: draft.ms / 1000 });
      setDraft(null);
    },
    discardDraft: () => setDraft(null),
    recording: rec.isRecording,
    recordingSec: Math.floor(rec.durationMillis / 1000),
  };
}
