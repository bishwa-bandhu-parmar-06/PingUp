import { useState } from 'react';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import type { ChatId } from '@/data/types';
import { MAX_ENCRYPTED_MEDIA_BYTES } from '@/lib/e2ee/media';
import { nav } from '@/lib/nav';
import { photoMime, setPendingPhotos, setPendingVideo } from '@/lib/pendingMedia';
import { canUseVideo } from '@/lib/videoKit';
import { MAX_BATCH_PHOTOS, useApp } from '@/store/AppStore';

const MIN_VOICE_MS = 700;

/**
 * Photos (camera / gallery) and voice notes for a chat. Works in Expo Go: expo-image-picker and
 * expo-audio are bundled there. Files go through the store's sendMedia (upload + offline queue).
 */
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

  /** Documents the server accepts (PDF, Office, text, zip; ≤32 MB, the encryption cap) — copied to the cache first, then into PingUp/Media/Sent. */
  async function pickDocument() {
    if (!chatId || busy) return;
    setBusy(true);
    try {
      const r = await DocumentPicker.getDocumentAsync({ type: [...DOC_TYPES], copyToCacheDirectory: true, multiple: false });
      const a = r.canceled ? undefined : r.assets[0];
      if (!a) return;
      const mimeType = a.mimeType && DOC_TYPES.includes(a.mimeType as (typeof DOC_TYPES)[number]) ? a.mimeType : undefined;
      if (!mimeType) return toast('PingUp can send PDF, Word, Excel, PowerPoint, text and zip files');
      // the phone encrypts the whole file in memory before upload: bigger files would fail after sending
      if (a.size && a.size > MAX_ENCRYPTED_MEDIA_BYTES) return toast(`Files up to ${MAX_ENCRYPTED_MEDIA_BYTES / (1024 * 1024)} MB can be sent`);
      sendMedia(chatId, { kind: 'document', uri: a.uri, mimeType, fileName: a.name });
    } catch {
      toast('Couldn’t open that file');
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
      const perm = source === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        toast(source === 'camera' ? 'Allow camera access to take a photo' : 'Allow photo access to send a picture');
        return;
      }
      // full quality from the picker: PingUp resizes + compresses once, after the preview (or keeps HD)
      const r = source === 'camera'
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: videos ? ['images', 'videos'] : ['images'], quality: 1, exif: false, allowsMultipleSelection: true, selectionLimit: MAX_BATCH_PHOTOS, orderedSelection: true });
      if (r.canceled || !r.assets.length) return;
      const first = r.assets[0];
      if (first.type === 'video') {
        if (r.assets.length > 1) toast('Videos are sent one at a time');
        setPendingVideo(chatId, { uri: first.uri, durationSec: first.duration ? first.duration / 1000 : undefined, width: first.width, height: first.height, size: first.fileSize });
        nav.push({ pathname: '/video-preview', params: { chatId } });
        return;
      }
      const photos = r.assets.filter((a) => a.type !== 'video');
      if (photos.length < r.assets.length) toast('Videos are sent one at a time — sending the photos');
      // WhatsApp-style preview: swipe, remove, caption, HD, then send all
      setPendingPhotos(chatId, photos.map((a) => ({ uri: a.uri, width: a.width, height: a.height, mimeType: photoMime(a.mimeType) })));
      nav.push({ pathname: '/media-preview', params: { chatId } });
    } catch {
      toast('Couldn’t open the picker');
    } finally {
      setBusy(false);
    }
  }

  async function startRecording() {
    if (!chatId || rec.isRecording) return;
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      toast('Allow microphone access to record a voice note');
      return;
    }
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
    } catch {
      toast('Couldn’t start recording');
    }
  }

  async function finish(send: boolean) {
    if (!rec.isRecording) return;
    const ms = rec.durationMillis;
    try {
      await recorder.stop();
    } finally {
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    }
    if (!send || !chatId) return;
    const uri = recorder.uri;
    if (!uri || ms < MIN_VOICE_MS) {
      toast('Hold on a little longer to record');
      return;
    }
    sendMedia(chatId, { kind: 'voice', uri, mimeType: 'audio/mp4', durationSec: ms / 1000 });
  }

  return {
    pickImage,
    pickDocument,
    startRecording,
    stopAndSend: () => finish(true),
    cancelRecording: () => finish(false),
    recording: rec.isRecording,
    recordingSec: Math.floor(rec.durationMillis / 1000),
  };
}
