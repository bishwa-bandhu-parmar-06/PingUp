import { useEffect, useRef } from 'react';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { createAudioPlayer, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type AudioPlayer } from 'expo-audio';
import type { ActiveCall } from '@/data/types';
import { getPerson } from '@/data/people';
import { rtcAvailable } from '@/lib/features';
import { callEngine } from '@/lib/rtc';
import { recordingTransition, shouldAutoRecord } from '@/lib/rtc/recording';
import { getMediaStore, log } from '@/lib/storage/expo';
import { useApp } from '@/store/AppStore';

let chime: AudioPlayer | null = null;
function playChime() {
  try {
    chime ??= createAudioPlayer(require('../../assets/sounds/recording-chime.wav'));
    void chime.seekTo(0).then(() => chime?.play()).catch(() => {});
  } catch {
    /* sound is a courtesy — the red pill is always shown */
  }
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
}

/**
 * Mounted once in the root layout. Runs the WebRTC engine for the active call (development build
 * only), applies low data mode, auto-records when the user chose that (the other person is told first),
 * runs the local recorder for consented recordings and files them in PingUp/Recordings.
 */
export function CallMediaHost() {
  const { state, callControls, toast } = useApp();
  const call = state.activeCall;
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const prevCall = useRef<ActiveCall | null>(null);
  const recMeta = useRef<{ callId?: string; startedAt: number; peer: string; media: 'voice' | 'video' } | null>(null);
  const autoAsked = useRef(new Set<string>());
  const lowDataSent = useRef(new Set<string>());

  // signalling: listen as soon as we're online, so an offer that beats the call screen isn't lost
  useEffect(() => {
    if (!state.live || !rtcAvailable) return;
    callEngine.attach(callControls.signal);
    return () => callEngine.attach(null);
  }, [state.live]); // eslint-disable-line react-hooks/exhaustive-deps

  // media engine lifecycle
  const callId = call?.callId;
  const connected = call?.phase === 'connected';
  const media = call?.media;
  useEffect(() => {
    if (!callId || !connected || media === 'group' || !media) {
      if (!callId) callEngine.stop();
      return;
    }
    if (!lowDataSent.current.has(callId) && state.callPrefs.lowData) {
      lowDataSent.current.add(callId);
      callControls.setMediaState(false, true);
    }
    if (!rtcAvailable) return;
    let cancelled = false;
    void callControls.iceServers().then((ice) => {
      if (cancelled) return;
      return callEngine.start({ callId, media, outgoing: !!call?.outgoing, lowData: call?.lowData ?? state.callPrefs.lowData, iceServers: ice }).then((ok) => {
        if (!ok && !cancelled) toast('Couldn’t start the microphone or camera');
      });
    });
    return () => { cancelled = true; };
  }, [callId, connected, media]); // eslint-disable-line react-hooks/exhaustive-deps

  // auto-record (Settings → Calls → Auto-record) — announced to the other person before anything is captured
  useEffect(() => {
    if (!call || !shouldAutoRecord(call, state.callPrefs, autoAsked.current)) return;
    autoAsked.current.add(call.callId!);
    void callControls.startRecording('auto');
  }, [callId, connected, state.callPrefs.recordingMode]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start(c: ActiveCall) {
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) throw new Error('mic_permission');
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      recMeta.current = { callId: c.callId, startedAt: Date.now(), peer: getPerson(c.personId).name, media: c.media === 'video' ? 'video' : 'voice' };
    } catch (err) {
      log.warn('recording_failed', { errorCode: 'start', err });
      toast('Couldn’t start recording on this phone');
      callControls.stopRecording(); // the other side's red pill goes away too
    }
  }

  async function finish(save: boolean) {
    const meta = recMeta.current;
    recMeta.current = null;
    if (!meta) return;
    let uri: string | null = null;
    try {
      await recorder.stop();
      uri = recorder.uri;
    } catch (err) {
      log.warn('recording_failed', { errorCode: 'stop', err });
    } finally {
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    }
    if (!uri) return;
    const store = getMediaStore();
    if (!save || !store) {
      try { new File(uri).delete(); } catch { /* temp file */ }
      return;
    }
    try {
      await store.saveRecording({
        tempUri: uri, callId: meta.callId, title: `Call with ${meta.peer}`, peerName: meta.peer, media: meta.media,
        durationSec: (Date.now() - meta.startedAt) / 1000, mimeType: 'audio/mp4',
      });
      toast('Recording saved privately · Settings → Calls → Call recordings');
    } catch (err) {
      log.warn('recording_failed', { errorCode: 'save', err });
      toast('Couldn’t save the recording');
    }
  }

  // consented recording: chime on both sides, local recorder on the recorder's phone
  useEffect(() => {
    const prev = prevCall.current;
    prevCall.current = call;
    const step = recordingTransition(prev, call);
    if (step.chime) playChime();
    if (step.recorder === 'start' && call) void start(call);
    else if (step.recorder) void finish(step.recorder === 'save');
  }, [call]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
