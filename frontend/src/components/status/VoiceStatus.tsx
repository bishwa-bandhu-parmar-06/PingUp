import React, { useEffect, useMemo, useState } from 'react';
import { Animated, PanResponder, Pressable, View, useAnimatedValue } from 'react-native';
import * as Haptics from 'expo-haptics';
import {
  RecordingPresets, getRecordingPermissionsAsync, requestRecordingPermissionsAsync, setAudioModeAsync,
  useAudioPlayer, useAudioPlayerStatus, useAudioRecorder, type AudioRecorder,
} from 'expo-audio';
import { ChevronLeft, Mic, Pause, Play, Trash2 } from 'lucide-react-native';
import { withSystemUi } from '@/lib/appLock';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { useLatest } from '@/components/editor/EditCanvas';
import { IconButton } from '@/components/IconButton';
import { voiceStatusRelease } from '@/components/screenLogic';
import { t } from '@/i18n';
import { openAppSettings } from '@/lib/appPermissions';
import { toBars, voiceTime, waveFor } from '@/lib/voiceWave';
import { colors, fonts } from '@/theme';

/** WhatsApp's limit for a voice status. Keep in step with the server (validators/status.ts). */
export const MAX_VOICE_STATUS_SEC = 30;
const MIN_VOICE_SEC = 1;
/** slide this far left (px) while holding the mic to throw the recording away */
export const CANCEL_SLIDE = 110;
const BARS = 40;
const PRESET = { ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true };

export interface VoiceClip { uri: string; durationSec: number; levels: number[] }
type Phase = 'idle' | 'recording';
interface Ui {
  setPhase: (p: Phase) => void;
  setElapsed: (s: number) => void;
  setLevels: (l: number[]) => void;
  setSlide: (dx: number) => void;
  setClip: (c: VoiceClip | null) => void;
  setHandsFree: (on: boolean) => void;
  /** the send button was tapped: post this recording */
  send: (c: VoiceClip) => void;
  toast: (t: string) => void;
}

/** (outside the component: players are native objects, set like this) */
function setMuted(p: { muted: boolean }, m: boolean) {
  p.muted = m;
}

/** dB (≈ -60…0) → 0.08…1 bar height */
const level = (db?: number) => (db == null ? 0.15 : Math.max(0.08, Math.min(1, (db + 60) / 60)));

/** One recording, outside React's state so the gesture can drive it: start on press, follow the finger (slide left
 *  past CANCEL_SLIDE = cancel), then see voiceStatusRelease. */
class VoiceSession {
  private ui: Ui;
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = 0;
  private levels: number[] = [];
  private active = false;
  /** pressed, but the recorder isn't running yet */
  private starting = false;
  /** released (or cancelled) before the recorder had started */
  private ended: 'keep' | 'send' | 'cancel' | null = null;
  private handsFree = false;
  private pressedAt = 0;

  constructor(ui: Ui) {
    this.ui = ui;
  }

  private setHandsFree(on: boolean) {
    this.handsFree = on;
    this.ui.setHandsFree(on);
  }

  press(rec: AudioRecorder) {
    if (this.handsFree) return; // the second tap: posts when the finger lifts
    this.pressedAt = Date.now();
    void this.start(rec);
  }

  release(rec: AudioRecorder) {
    const next = voiceStatusRelease(this.handsFree, Date.now() - this.pressedAt);
    if (next !== 'handsFree') return void this.end(rec, next);
    if (!this.active && !this.starting) return;
    this.setHandsFree(true);
    this.ui.setSlide(0);
  }

  /** the system took the touch away: only a held recording is thrown away */
  interrupted(rec: AudioRecorder) {
    if (this.handsFree) this.ui.setSlide(0);
    else void this.end(rec, 'cancel');
  }

  async start(rec: AudioRecorder) {
    if (this.active || this.starting) return;
    this.starting = true;
    this.ended = null;
    try {
      await this.begin(rec);
    } finally {
      this.starting = false;
      if (!this.active) this.setHandsFree(false);
    }
  }

  private async begin(rec: AudioRecorder) {
    // first time: ask, and let them hold again once allowed (the dialog breaks the press)
    const had = await getRecordingPermissionsAsync();
    if (!had.granted) {
      // "Don't allow" for good: the system won't ask again — send them to the app's settings page
      if (!had.canAskAgain) {
        this.ui.toast(t('status.micSettings'));
        openAppSettings();
        return;
      }
      const p = await withSystemUi(() => requestRecordingPermissionsAsync());
      this.ui.toast(p.granted ? t('status.nowHold') : t('status.allowMic'));
      return;
    }
    if (this.ended) return; // a quick tap: already let go
    try {
      this.levels = [];
      this.ui.setClip(null);
      this.ui.setLevels([]);
      this.ui.setElapsed(0);
      this.ui.setSlide(0);
      this.ui.setPhase('recording');
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      if (!this.ended) await rec.prepareToRecordAsync();
      // let go (or left the screen) while it was starting: the microphone never opens
      if (this.ended) {
        await rec.stop().catch(() => {}); // a prepared recorder can't be prepared again until it is stopped
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
        this.ui.setPhase('idle');
        if (this.ended !== 'cancel') this.ui.toast(t('status.holdThenLetGo'));
        return;
      }
      rec.record();
      this.active = true;
      this.started = Date.now();
      this.timer = setInterval(() => {
        const st = rec.getStatus();
        const secs = (st.durationMillis || Date.now() - this.started) / 1000;
        this.levels.push(level(st.metering));
        this.ui.setLevels(this.levels.slice(-BARS));
        this.ui.setElapsed(secs);
        if (secs >= MAX_VOICE_STATUS_SEC) void this.end(rec, 'keep');
      }, 100);
    } catch {
      this.active = false;
      await rec.stop().catch(() => {});
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
      this.ui.setPhase('idle');
      this.ui.toast(t('status.couldntStartRec'));
    }
  }

  move(rec: AudioRecorder, dx: number) {
    if (!this.active) return;
    const d = Math.min(0, dx);
    this.ui.setSlide(d);
    if (d <= -CANCEL_SLIDE) void this.end(rec, 'cancel');
  }

  async end(rec: AudioRecorder, how: 'keep' | 'send' | 'cancel') {
    if (!this.active) {
      this.ended = how;
      return;
    }
    this.active = false;
    this.setHandsFree(false);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const secs = Math.min(MAX_VOICE_STATUS_SEC, (rec.getStatus().durationMillis || Date.now() - this.started) / 1000);
    try {
      await rec.stop();
    } catch {
      /* nothing recorded */
    }
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    this.ui.setPhase('idle');
    this.ui.setSlide(0);
    if (how === 'cancel') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      return;
    }
    if (!rec.uri || secs < MIN_VOICE_SEC) {
      this.ui.toast(t('status.holdThenLetGo'));
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const clip = { uri: rec.uri, durationSec: Math.round(secs * 10) / 10, levels: toBars(this.levels) };
    this.ui.setClip(clip);
    if (how === 'send') this.ui.send(clip);
  }
}

/** Tap- or hold-to-record for a voice status: state for the card / bar, plus the mic button's gesture. */
export function useVoiceStatusRecorder(toast: (t: string) => void, onSend: (c: VoiceClip) => void) {
  const recorder = useAudioRecorder(PRESET);
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const [slide, setSlide] = useState(0);
  const [clip, setClip] = useState<VoiceClip | null>(null);
  const [handsFree, setHandsFree] = useState(false);
  const latestSend = useLatest(onSend);
  const [session] = useState(() => new VoiceSession({ setPhase, setElapsed, setLevels, setSlide, setClip, setHandsFree, send: (c) => latestSend()(c), toast }));
  const latest = useLatest(recorder);

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => session.press(latest()),
    onPanResponderMove: (_, g) => session.move(latest(), g.dx),
    onPanResponderRelease: () => session.release(latest()),
    onPanResponderTerminate: () => session.interrupted(latest()),
  }), [session, latest]);

  // leaving the screen mid-recording throws it away
  useEffect(() => () => void session.end(latest(), 'cancel'), [session, latest]);

  return { recording: phase === 'recording', handsFree, cancel: () => void session.end(latest(), 'cancel'), elapsed, levels, slide, clip, discard: () => setClip(null), micHandlers: pan.panHandlers };
}

/** The rounded card in the middle of a voice status: my photo with a mic badge, then `children`. */
export function VoiceCard({ personId, children }: { personId: string; children: React.ReactNode }) {
  return (
    <View style={{ marginHorizontal: 28, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 14, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.18)' }}>
      <View>
        <Avatar id={personId} size={68} />
        <View style={{ position: 'absolute', right: -2, bottom: 0 }}>
          <Mic size={24} color="#fff" strokeWidth={2.4} />
        </View>
      </View>
      <View style={{ flex: 1, minHeight: 40, justifyContent: 'center' }}>{children}</View>
    </View>
  );
}

/** Not recorded yet: a dotted line. */
export function VoiceDots() {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingRight: 6 }} accessibilityLabel={t('status.noRecording')}>
      {Array.from({ length: 34 }, (_, i) => <View key={i} style={{ width: 3, height: 3, borderRadius: 1.5, backgroundColor: 'rgba(0,0,0,0.35)' }} />)}
    </View>
  );
}

/** While recording: the time and the live level bars. */
export function VoiceLive({ elapsed, levels }: { elapsed: number; levels: number[] }) {
  const bars = levels.length >= BARS ? levels : [...Array.from({ length: BARS - levels.length }, () => 0), ...levels];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }} accessibilityLabel={t('status.recordingA11y', { time: voiceTime(elapsed) })}>
      <AppText color="#fff" style={{ fontFamily: fonts.semibold, fontSize: 15, minWidth: 36 }}>{voiceTime(elapsed)}</AppText>
      <View style={{ flex: 1, height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        {bars.map((v, i) => <View key={i} style={{ width: 2.5, height: Math.max(3, v * 34), borderRadius: 2, backgroundColor: v ? '#fff' : 'rgba(255,255,255,0.3)' }} />)}
      </View>
    </View>
  );
}

/** A recorded voice status: ▶ / ❚❚, the waveform with a progress dot, and (in the composer) 🗑. In the viewer it
 *  plays by itself while the status is on screen. */
export function VoicePlayer({ uri, durationSec, levels, seed, onDelete, autoPlay, paused, muted, onLoading }: {
  onLoading?: (loading: boolean) => void;
  uri: string; durationSec: number; levels?: number[]; seed?: string; onDelete?: () => void; autoPlay?: boolean; paused?: boolean; muted?: boolean;
}) {
  const player = useAudioPlayer(uri, { updateInterval: 80 });
  const status = useAudioPlayerStatus(player);
  const bars = useMemo(() => (levels?.length ? levels : waveFor(seed ?? uri, BARS)), [levels, seed, uri]);
  const dur = status.duration || durationSec || 1;
  const pos = status.didJustFinish ? 0 : status.currentTime;
  const progress = Math.max(0, Math.min(1, pos / dur));
  const dot = useAnimatedValue(0);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (status.didJustFinish) { player.pause(); void player.seekTo(0); }
  }, [status.didJustFinish, player]);
  useEffect(() => { onLoading?.(!status.isLoaded); }, [status.isLoaded, onLoading]);
  useEffect(() => setMuted(player, !!muted), [player, muted]);
  useEffect(() => {
    if (!autoPlay) return;
    if (paused) player.pause();
    else {
      void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
      player.play();
    }
  }, [autoPlay, paused, player]);
  useEffect(() => { dot.setValue(progress * width); }, [dot, progress, width]);

  const toggle = () => {
    if (status.playing) return player.pause();
    void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    player.play();
  };

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Pressable onPress={toggle} hitSlop={10} accessibilityRole="button" accessibilityLabel={status.playing ? t('status.pause') : t('status.playDur', { time: voiceTime(dur) })}>
        {status.playing ? <Pause size={26} color="#fff" fill="#fff" /> : <Play size={26} color="#fff" fill="#fff" />}
      </Pressable>
      <View style={{ flex: 1 }}>
        <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          {bars.map((v, i) => (
            <View key={i} style={{ width: 2.5, height: Math.max(4, v * 32), borderRadius: 2, backgroundColor: (i + 0.5) / bars.length <= progress ? '#fff' : 'rgba(0,0,0,0.35)' }} />
          ))}
          <Animated.View pointerEvents="none" style={{ position: 'absolute', left: -7, width: 14, height: 14, borderRadius: 7, backgroundColor: '#fff', transform: [{ translateX: dot }] }} />
        </View>
        <AppText color="rgba(255,255,255,0.85)" style={{ fontSize: 12, marginTop: 2 }}>{voiceTime(status.playing || pos > 0 ? pos : dur)}</AppText>
      </View>
      {onDelete ? (
        <Pressable onPress={() => { player.pause(); onDelete(); }} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('status.deleteRecording')}>
          <Trash2 size={23} color="#fff" />
        </Pressable>
      ) : null}
    </View>
  );
}

/** The bottom bar while recording: ● 0:07, then ‹ Slide to cancel (held, moves with the finger) or, hands-free,
 *  "tap to send" and 🗑. */
export function VoiceRecordingStrip({ elapsed, slide, handsFree, onDelete }: { elapsed: number; slide: number; handsFree: boolean; onDelete: () => void }) {
  const near = slide <= -CANCEL_SLIDE * 0.6;
  return (
    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 6 }}>
      <Mic size={20} color={colors.danger} />
      <AppText color="#fff" style={{ fontFamily: fonts.semibold, fontSize: 15, minWidth: 40 }}>{voiceTime(elapsed)}</AppText>
      {handsFree ? (
        <>
          <AppText color="rgba(255,255,255,0.8)" style={{ flex: 1, fontSize: 14.5 }} numberOfLines={1}>{t('composer.tapToSend')}</AppText>
          <IconButton icon={Trash2} label={t('status.deleteRecording')} color="#fff" onPress={onDelete} />
        </>
      ) : (
      <View style={{ flex: 1, alignItems: 'center', transform: [{ translateX: slide * 0.6 }] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, opacity: near ? 0.5 : 1 }}>
          <ChevronLeft size={18} color="rgba(255,255,255,0.8)" />
          <AppText color="rgba(255,255,255,0.8)" style={{ fontSize: 14.5 }}>{t('status.slideCancel')}</AppText>
        </View>
      </View>
      )}
    </View>
  );
}
