import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { createAudioPlayer, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type AudioPlayer } from 'expo-audio';
import type { ActiveCall } from '@/data/types';
import { getPerson } from '@/data/people';
import { contactsStore } from '@/lib/contactsStore';
import { rtcAvailable } from '@/lib/features';
import { groupCall, useGroupCall, type AdoptedRoom } from '@/lib/groupCall';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { nativeCall, type CallRoute } from '@/lib/rtc/nativeCall';
import { recordingTransition, shouldAutoRecord } from '@/lib/rtc/recording';
import { getMediaStore, log } from '@/lib/storage/expo';
import { useApp } from '@/store/AppStore';

/** a call whose media path is down this long (no network at all) is hung up on this phone */
const RECONNECT_GIVE_UP_MS = 45_000;
/** "Add participant": the 1-to-1 connection keeps the audio at most this long while the room connects */
const HANDOVER_MAX_MS = 10_000;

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

/** Mounted once in the root layout. */
export function CallMediaHost() {
  const { state, callControls, toast, endCall } = useApp();
  const ready = callControls.ready;
  const call = state.activeCall;
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const prevCall = useRef<ActiveCall | null>(null);
  const recMeta = useRef<{ callId?: string; startedAt: number; peer: string; media: 'voice' | 'video' } | null>(null);
  const autoAsked = useRef(new Set<string>());
  const lowDataSent = useRef(new Set<string>());
  const engine = useCallEngine();
  const { room } = useGroupCall();
  const contacts = useSyncExternalStore(contactsStore.subscribe, contactsStore.get);

  // the media path stayed down too long (no network at all): hang up here, like the server does for the other side
  useEffect(() => {
    if (!engine.reconnecting || !engine.callId) return;
    const t = setTimeout(() => {
      if (!callEngine.getState().reconnecting) return;
      log.event('call_dropped', { errorCode: 'reconnect_timeout' });
      endCall();
      toast('Call dropped · connection lost');
    }, RECONNECT_GIVE_UP_MS);
    return () => clearTimeout(t);
  }, [engine.reconnecting, engine.callId]); // eslint-disable-line react-hooks/exhaustive-deps

  // a new 1-to-1 call starts with fresh controls: unmuted, front camera, speaker only for video
  const callKey = call ? (call.callId ?? `demo:${call.personId}`) : null;
  useEffect(() => {
    if (callKey && call) callEngine.resetControls(call.media === 'video' ? 'video' : 'voice');
  }, [callKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // keep the call's microphone / camera alive while PingUp is in the background (Android 14+ cuts
  // them otherwise): an "Ongoing call" foreground service from connect until hang-up
  // started while dialling (Android refuses the microphone to a service started from the background), and
  // again once connected and once the microphone was allowed: a repeat only updates it
  const serviceKey = call && call.media !== 'group'
    ? `${callKey}:${call.media}:${call.phase === 'connected'}:${engine.micOn}`
    : room && !room.waiting ? `room:${room.roomId}:${room.media}:${room.micOn}` : null;
  const serviceOn = useRef(false);
  useEffect(() => {
    if (!serviceKey) {
      if (serviceOn.current) nativeCall.stopService();
      serviceOn.current = false;
      return;
    }
    serviceOn.current = true;
    if (call && call.media !== 'group') nativeCall.startService(getPerson(call.personId).name, call.media === 'video');
    else if (room) nativeCall.startService(room.media === 'video' ? 'Group video call' : 'Group voice call', room.media === 'video');
  }, [serviceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // the camera was refused (call start or voice → video): the call goes on audio-only — say why, and how to fix it
  useEffect(() => {
    if (engine.mediaError !== 'camera') return;
    toast('Camera unavailable · allow PingUp to use the camera in Settings', { label: 'Settings', onPress: () => void Linking.openSettings().catch(() => {}) });
  }, [engine.mediaError]); // eslint-disable-line react-hooks/exhaustive-deps

  // the phone's in-call audio: loudspeaker or earpiece / headset, and back to normal after the call
  const out = call ? engine : room;
  const route: CallRoute | null = !out ? null : !out.speaker ? 'earpiece' : out.speakerPicked ? 'speaker' : 'auto';
  const routed = useRef(false);
  const routeRef = useRef(route);
  /** expo-audio's recorder setup switches the phone out of in-call mode: put the call's route back */
  const restoreRoute = () => { if (routeRef.current) nativeCall.setAudio(routeRef.current); };
  useEffect(() => {
    routeRef.current = route;
    if (!route) {
      if (routed.current) nativeCall.setAudio('off');
      routed.current = false;
      return;
    }
    routed.current = true;
    nativeCall.setAudio(route);
  }, [route]);

  // Silence unknown callers also covers call pushes while PingUp is closed: tell the phone who's a
  // contact (wait for the address book to load, or every caller would be silenced meanwhile)
  const silence = state.settings.silenceUnknown;
  useEffect(() => {
    if (silence && !contacts.book && contacts.enabled && contacts.permission !== 'denied') return;
    nativeCall.setSilence(silence, silence ? (contacts.book?.onPingUp ?? []).map((r) => r.user.id) : []);
  }, [silence, contacts.book, contacts.enabled, contacts.permission]);

  // voice → video (either phone switched): loudspeaker, like a video call starts
  const mediaKey = call?.callId ? `${call.callId}:${call.media}` : null;
  const prevMedia = useRef<string | null>(null);
  useEffect(() => {
    const before = prevMedia.current;
    prevMedia.current = mediaKey;
    if (before && mediaKey && before === `${call?.callId}:voice` && call?.media === 'video') callEngine.setSpeaker(true, callEngine.getState().speaker && callEngine.getState().speakerPicked);
  }, [mediaKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Add participant" (mine or theirs): the call became a group call room — move into it before the
  // 1-to-1 call ends here. The camera goes to the room; this connection's audio runs until the room's is up.
  const callRef = useRef(call);
  useEffect(() => { callRef.current = call; }, [call]);
  useEffect(() => {
    if (!ready) return;
    return callControls.onCallMoved?.((m) => {
      const c = callRef.current;
      const e = callEngine.getState();
      if (e.callId === m.callId) callEngine.beginHandover();
      groupCall.adopt(m.room as AdoptedRoom, {
        startedAt: c?.callId === m.callId ? c.startedAt : Date.now(),
        muted: e.muted,
        video: m.room.media === 'video' && !e.cameraOff,
        speaker: e.speaker || m.room.media === 'video',
        speakerPicked: e.speaker && e.speakerPicked,
      });
    });
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const roomStreams = room ? Object.keys(room.streams).length : 0;
  useEffect(() => {
    if (!engine.handover) return;
    if (call || !room || roomStreams > 0) { callEngine.stop(); return; }
    const t = setTimeout(() => callEngine.stop(), HANDOVER_MAX_MS);
    return () => clearTimeout(t);
  }, [engine.handover, !!call, !!room, roomStreams]); // eslint-disable-line react-hooks/exhaustive-deps

  // signalling: listen as soon as we're online, so an offer that beats the call screen isn't lost
  useEffect(() => {
    if (!ready || !rtcAvailable) return;
    callEngine.attach(callControls.signal);
    return () => callEngine.attach(null);
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // media engine lifecycle
  const callId = call?.callId;
  const connected = call?.phase === 'connected';
  const media = call?.media;
  useEffect(() => {
    if (!callId || !connected || media === 'group' || !media) {
      // a call that moved into a group call room is stopped once the room's media is up (above)
      if (!callId && !callEngine.getState().handover) callEngine.stop();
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
        if (ok || cancelled) return;
        // no microphone: a call nobody can hear is no call — hang up and point to the permission
        log.event('call_dropped', { errorCode: 'mic_unavailable' });
        endCall();
        toast('Couldn’t use the microphone · allow PingUp to use it in Settings', { label: 'Settings', onPress: () => void Linking.openSettings().catch(() => {}) });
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
      restoreRoute();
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
      restoreRoute();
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
