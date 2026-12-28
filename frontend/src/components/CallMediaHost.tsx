import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { createAudioPlayer, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type AudioPlayer } from 'expo-audio';
import { withSystemUi } from '@/lib/appLock';
import type { ActiveCall } from '@/data/types';
import { getPerson } from '@/data/people';
import { contactsStore } from '@/lib/contactsStore';
import { nav } from '@/lib/nav';
import { rtcAvailable } from '@/lib/features';
import { groupCall, useGroupCall, type AdoptedRoom, groupIsVideo } from '@/lib/groupCall';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { kindStep, speakerFor } from '@/lib/rtc/callKind';
import '@/lib/rtc/callTask';
import { noteDirectCall } from '@/lib/rtc/crashEnd';
import { buildRtcConfig } from '@/lib/rtc/ice';
import { protectIpNow } from '@/lib/rtc/ipProtectCore';
import '@/lib/ipProtect';
import { nativeCall, type CallRoute } from '@/lib/rtc/nativeCall';
import { ongoingStep } from '@/lib/rtc/ongoingCore';
import { recordingTransition, shouldAutoRecord } from '@/lib/rtc/recording';
import { getMediaStore, log } from '@/lib/storage/expo';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';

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
  const { state, callControls, toast, endCall, setCall } = useApp();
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
    const timer = setTimeout(() => {
      if (!callEngine.getState().reconnecting) return;
      log.event('call_dropped', { errorCode: 'reconnect_timeout' });
      endCall();
      toast(t('callScreen.dropped'));
    }, RECONNECT_GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [engine.reconnecting, engine.callId]); // eslint-disable-line react-hooks/exhaustive-deps

  // call waiting: which engine is the active call's, and who has each call on hold (runs before the effects below)
  const held = state.heldCall;
  useEffect(() => {
    callEngine.sync({
      active: call?.callId ? { callId: call.callId, me: !!call.heldByMe, peer: !!call.heldByPeer } : null,
      held: held?.callId ? { callId: held.callId, me: true, peer: !!held.heldByPeer } : null,
    });
  }, [call?.callId, call?.heldByMe, call?.heldByPeer, held?.callId, held?.heldByPeer]);

  // a new 1-to-1 call starts with fresh controls: unmuted, front camera, speaker only for video
  const callKey = call ? (call.callId ?? `demo:${call.personId}`) : null;
  useEffect(() => {
    if (callKey && call) callEngine.resetControls(call.media === 'video' ? 'video' : 'voice', call.callId);
  }, [callKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const directCallId = call && call.media !== 'group' ? call.callId ?? null : null;
  useEffect(() => { noteDirectCall(directCallId); }, [directCallId]);

  // Foreground service that keeps the mic / camera alive in the background (Android 14+).
  // Started while dialling, because Android refuses the mic to a service started later; a repeat only updates it.
  const roomVideo = !!room && groupIsVideo(room);
  const serviceKey = call && call.media !== 'group'
    ? `${callKey}:${call.media}:${call.phase === 'connected'}:${engine.micOn}:${!!engine.localUrl}:${engine.muted}`
    : room && !room.waiting ? `room:${room.roomId}:${roomVideo}:${room.micOn}:${!!room.localUrl}:${room.muted}` : null;
  const serviceOn = useRef(false);
  useEffect(() => {
    if (!serviceKey) {
      if (serviceOn.current) nativeCall.stopService();
      serviceOn.current = false;
      return;
    }
    serviceOn.current = true;
    if (call && call.media !== 'group') nativeCall.startService(getPerson(call.personId).name, call.media === 'video', engine.muted);
    else if (room) nativeCall.startService(roomVideo ? t('callScreen.groupVideo') : t('callScreen.groupVoice'), roomVideo, room.muted);
  }, [serviceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mute / Unmute / Hang up on the ongoing-call notification: the call in front (1-to-1 first, else the group room)
  const ongoing = useRef({ call, room, endCall });
  useEffect(() => { ongoing.current = { call, room, endCall }; });
  useEffect(() => {
    const sub = nativeCall.onOngoing((action) => {
      const { call: c, room: r, endCall: end } = ongoing.current;
      const step = ongoingStep(action, { direct: !!c && c.media !== 'group', room: !!r && !r.waiting });
      if (step === 'endDirect') end();
      else if (step === 'leaveRoom') void groupCall.leave().catch(() => {});
      else if (step === 'muteDirect' || step === 'unmuteDirect') callEngine.setMuted(step === 'muteDirect');
      else if (step === 'muteRoom' || step === 'unmuteRoom') groupCall.setMuted(step === 'muteRoom');
      // nothing to act on: a leftover notification
      else nativeCall.stopService();
    });
    return () => sub.remove();
  }, []);

  // the camera was refused (call start or voice → video): the call goes on audio-only — say why, and how to fix it
  useEffect(() => {
    if (engine.mediaError !== 'camera') return;
    toast(t('callScreen.camUnavailable'), { label: t('common.settings'), onPress: () => void Linking.openSettings().catch(() => {}) });
  }, [engine.mediaError]); // eslint-disable-line react-hooks/exhaustive-deps

  // sharing ended without the Stop button (Android's own stop, a lost permission): the other person is told too
  useEffect(() => {
    if (!rtcAvailable || !call?.callId || call.screenShare !== 'me' || engine.callId !== call.callId || engine.sharing) return;
    void callControls.shareScreen(false);
  }, [engine.sharing, engine.callId, call?.callId, call?.screenShare]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // Silence unknown callers also covers call pushes while Vaanio is closed: tell the phone who's a
  // contact (wait for the address book to load, or every caller would be silenced meanwhile)
  const silence = state.settings.silenceUnknown;
  useEffect(() => {
    if (silence && !contacts.book && contacts.enabled && contacts.permission !== 'denied') return;
    nativeCall.setSilence(silence, silence ? (contacts.book?.onPingUp ?? []).map((r) => r.user.id) : []);
  }, [silence, contacts.book, contacts.enabled, contacts.permission]);

  // tell the other person when my camera goes on or off, and switch between voice and video call with both cameras
  const announced = useRef(new Map<string, boolean | null>());
  const online = state.online;
  useEffect(() => {
    // it may not have reached them while I was offline: say it again
    if (!online) for (const id of announced.current.keys()) announced.current.set(id, null);
  }, [online]);
  useEffect(() => {
    if (!call?.callId || call.phase !== 'connected' || call.media === 'group') return;
    const e = callEngine.getState();
    if (e.callId && e.callId !== call.callId) return; // the engine is still on the other call
    const { mine, tell, said, next } = kindStep(call, e.cameraOff, announced.current.get(call.callId), online);
    announced.current.set(call.callId, said);
    if (tell) callControls.setMediaState(mine, !!call.lowData);
    if (!next) return;
    // the camera is released: ending low data mode later must not light it by itself
    if (next.media === 'voice') callEngine.freeCamera();
    setCall(next);
    if (next.media === 'voice') toast(t('callExtras.nowVoice'));
    else if (!mine) toast(t('callScreen.turnedOnVideo', { name: getPerson(call.personId).name }));
  }, [call, engine.cameraOff, engine.callId, online]); // eslint-disable-line react-hooks/exhaustive-deps

  // a group call where everyone turned the camera off
  const roomKind = room && !room.waiting ? `${room.roomId}:${roomVideo}` : null;
  const prevRoom = useRef<string | null>(null);
  useEffect(() => {
    if (room && prevRoom.current === `${room.roomId}:true` && roomKind === `${room.roomId}:false`) toast(t('callExtras.nowVoice'));
    prevRoom.current = roomKind;
  }, [roomKind]); // eslint-disable-line react-hooks/exhaustive-deps

  // voice ↔ video: loudspeaker for video, back to the earpiece for voice
  const mediaKey = call?.callId ? `${call.callId}:${call.media}` : null;
  const prevMedia = useRef<string | null>(null);
  useEffect(() => {
    const before = prevMedia.current;
    prevMedia.current = mediaKey;
    if (!before || !mediaKey || before === mediaKey || !before.startsWith(`${call?.callId}:`) || !call || call.media === 'group') return;
    const to = speakerFor(call.media, callEngine.getState());
    callEngine.setSpeaker(to.speaker, to.picked);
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
      const mine = e.callId === m.callId;
      // only a camera I really had on goes to the room (never the call's media type); asked before the handover frees it
      const camera = mine && callEngine.cameraLive() && (m.room as AdoptedRoom).video?.[groupCall.myId] !== false;
      if (mine) callEngine.beginHandover();
      groupCall.adopt(m.room as AdoptedRoom, {
        startedAt: c?.callId === m.callId ? c.startedAt : Date.now(),
        muted: e.muted,
        video: m.room.media === 'video' && camera,
        speaker: e.speaker || Object.values((m.room as AdoptedRoom).video ?? {}).some(Boolean),
        speakerPicked: e.speaker && e.speakerPicked,
      });
    });
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const roomStreams = room ? Object.keys(room.streams).length : 0;
  useEffect(() => {
    if (!engine.handover) return;
    // only the moved call's engine: never a call on hold or a new active call
    if (call || !room || roomStreams > 0) { callEngine.stopHandover(); return; }
    const t = setTimeout(() => callEngine.stopHandover(), HANDOVER_MAX_MS);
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
  // once per call: a switch between voice and video must not run the start-up checks (they can hang up) again
  const mediaNow = useRef(media);
  useEffect(() => { mediaNow.current = media; }, [media]);
  const connectedNow = useRef(connected);
  // layout effects run before the preview effect's cleanup, so it sees this render's value
  useLayoutEffect(() => { connectedNow.current = connected; });
  // my outgoing video call is ringing: show my camera meanwhile (start() takes it over on connect)
  const ringPreview = !!callId && !connected && media === 'video' && !!call?.outgoing && !(call?.lowData ?? state.callPrefs.lowData) && rtcAvailable;
  useEffect(() => {
    if (!ringPreview || !callId) return;
    void callEngine.preview(callId);
    // on connect start() takes the camera over; a call that ends is stopped below
    return () => { if (!connectedNow.current && !callEngine.getState().callId) callEngine.endPreview(); };
  }, [ringPreview, callId]);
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
    /** before an ICE restart: fresh TURN passwords, same Protect IP rule */
    const refreshIce = async () => {
      const fresh = buildRtcConfig(await callControls.iceServers(), await protectIpNow());
      return fresh.ok ? fresh.config : null;
    };
    void Promise.all([callControls.iceServers(), protectIpNow()]).then(([ice, protectIp]) => {
      if (cancelled) return;
      const cfg = buildRtcConfig(ice, protectIp);
      if (!cfg.ok) {
        // Protect IP is on and there's no relay: hang up rather than reveal this phone's IP
        log.event('call_dropped', { errorCode: 'no_relay' });
        endCall();
        toast(t('callScreen.noRelay'), { label: t('common.settings'), onPress: () => nav.push('/privacy-calls') });
        return;
      }
      return callEngine.start({ callId, media: mediaNow.current === 'video' ? 'video' : 'voice', outgoing: !!call?.outgoing, lowData: call?.lowData ?? state.callPrefs.lowData, iceServers: cfg.config.iceServers, iceTransportPolicy: cfg.config.iceTransportPolicy, refreshIce }).then((ok) => {
        if (ok || cancelled) return;
        // no microphone: a call nobody can hear is no call — hang up and point to the permission
        log.event('call_dropped', { errorCode: 'mic_unavailable' });
        endCall();
        toast(t('callScreen.micFail'), { label: t('common.settings'), onPress: () => void Linking.openSettings().catch(() => {}) });
      });
    });
    return () => { cancelled = true; };
  }, [callId, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  // auto-record (Settings → Calls → Auto-record) — announced to the other person before anything is captured
  useEffect(() => {
    if (!call || !shouldAutoRecord(call, state.callPrefs, autoAsked.current)) return;
    autoAsked.current.add(call.callId!);
    void callControls.startRecording('auto');
  }, [callId, connected, state.callPrefs.recordingMode]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start(c: ActiveCall) {
    try {
      const perm = await withSystemUi(() => requestRecordingPermissionsAsync());
      if (!perm.granted) throw new Error('mic_permission');
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      restoreRoute();
      await recorder.prepareToRecordAsync();
      recorder.record();
      recMeta.current = { callId: c.callId, startedAt: Date.now(), peer: getPerson(c.personId).name, media: c.media === 'video' ? 'video' : 'voice' };
    } catch (err) {
      log.warn('recording_failed', { errorCode: 'start', err });
      await recorder.stop().catch(() => {}); // else it can't be prepared again
      toast(t('callScreen.recStartFail'));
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
        tempUri: uri, callId: meta.callId, title: t('misc.recordingTitle', { name: meta.peer }), peerName: meta.peer, media: meta.media,
        durationSec: (Date.now() - meta.startedAt) / 1000, mimeType: 'audio/mp4',
      });
      toast(t('callScreen.recSaved'));
    } catch (err) {
      log.warn('recording_failed', { errorCode: 'save', err });
      toast(t('callScreen.recSaveFail'));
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
