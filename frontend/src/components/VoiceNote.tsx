import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, Pressable, View } from 'react-native';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus, type AudioPlayer } from 'expo-audio';
import { Mic, Pause, Play } from 'lucide-react-native';
import { createOneAtATime } from '@/lib/oneAtATime';
import { seekFraction, voiceTime, waveFor } from '@/lib/voiceWave';
import { useBubbleInk } from '@/lib/bubbleTheme';
import { colors, fonts, inkOn, rgba } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { useLatest } from './editor/EditCanvas';
import { MediaLoader, type LoaderState } from './MediaLoader';
import { useBubbleWidth } from './bubbleWidth';
import { t } from '@/i18n';

const SPEEDS = [1, 1.5, 2] as const;
type Speed = (typeof SPEEDS)[number];
const nextSpeed = (s: Speed) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length];

/** voice notes played on this phone (the mic badge turns from accent to grey, like WhatsApp) */
const played = new Set<string>();
const playing1 = createOneAtATime<AudioPlayer>();

export interface VoiceShared {
  /** message id (waveform shape, played state) */
  id: string;
  senderId: string;
  bubbleColor: string;
  /** time + ticks, shown under the waveform on the right */
  meta?: React.ReactNode;
  onLongPress?: () => void;
}

/** Demo mode: a pretend player (no file). */
export function VoiceNote({ durationSec, ...shared }: VoiceShared & { durationSec: number }) {
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [speed, setSpeed] = useState<Speed>(1);
  const speedRef = useRef(speed);
  useEffect(() => { speedRef.current = speed; }, [speed]);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      setPos((p) => {
        const n = p + 0.1 * speedRef.current;
        if (n >= durationSec) { setPlaying(false); return 0; }
        return n;
      });
    }, 100);
    return () => clearInterval(t);
  }, [playing, durationSec]);
  return (
    <VoiceNoteView
      {...shared} playing={playing} pos={pos} durationSec={durationSec} speed={speed}
      onToggle={() => setPlaying((p) => !p)} onSpeed={() => setSpeed(nextSpeed)} onSeek={(f) => setPos(f * durationSec)}
    />
  );
}

/** A real voice note: the decrypted file on this phone, played with expo-audio. */
export function LiveVoiceNote({ uri, durationSec, loader, ...shared }: VoiceShared & { uri: string; durationSec: number; loader?: LoaderState | null }) {
  const player = useAudioPlayer(uri, { updateInterval: 80 });
  const status = useAudioPlayerStatus(player);
  const [speed, setSpeed] = useState<Speed>(1);
  const duration = status.duration || durationSec || 1;
  useEffect(() => () => playing1.gone(player), [player]);
  useEffect(() => {
    if (status.didJustFinish) { player.pause(); void player.seekTo(0); }
  }, [status.didJustFinish, player]);
  return (
    <VoiceNoteView
      {...shared} loader={loader} playing={status.playing} pos={status.currentTime} durationSec={duration} speed={speed}
      onToggle={() => {
        if (status.playing) return player.pause();
        // play through the speaker even when the phone is on silent
        void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
        playing1.started(player);
        player.play();
      }}
      onSpeed={() => {
        const next = nextSpeed(speed);
        setSpeed(next);
        player.setPlaybackRate(next);
      }}
      onSeek={(f) => void player.seekTo(f * duration)}
    />
  );
}

/** Not on this phone yet (downloading / decrypting, or waiting to retry): same layout, loader instead of ▶. */
export function PendingVoiceNote({ durationSec, loader, ...shared }: VoiceShared & { durationSec: number; loader: LoaderState | null }) {
  return <VoiceNoteView {...shared} loader={loader ?? { kind: 'active', direction: shared.senderId === 'me' ? 'up' : 'down' }} playing={false} pos={0} durationSec={durationSec} speed={1} />;
}

/** Voice-note bubble: play / pause, a waveform to seek on, the time, and the sender's photo or speed button. */
function VoiceNoteView({ id, senderId, bubbleColor, meta, onLongPress, loader, playing, pos, durationSec, speed, onToggle, onSpeed, onSeek }: VoiceShared & {
  loader?: LoaderState | null; playing: boolean; pos: number; durationSec: number; speed: Speed;
  onToggle?: () => void; onSpeed?: () => void; onSeek?: (fraction: number) => void;
}) {
  const wave = useMemo(() => waveFor(id), [id]);
  const [width, setWidth] = useState(0);
  const [left, setLeft] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const [wasPlayed, setWasPlayed] = useState(() => played.has(id));
  const waveRef = useRef<React.ComponentRef<typeof View>>(null);
  const latest = useLatest({ width, left, onSeek });

  // drag the dot along the waveform (a tap seeks too; a long press still selects the message)
  const scrub = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, s) => Math.abs(s.dx) > 6 && Math.abs(s.dx) > Math.abs(s.dy) * 1.5,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => setDrag(seekFraction(e.nativeEvent.pageX - latest().left, latest().width)),
    onPanResponderMove: (e) => setDrag(seekFraction(e.nativeEvent.pageX - latest().left, latest().width)),
    onPanResponderRelease: (e) => {
      latest().onSeek?.(seekFraction(e.nativeEvent.pageX - latest().left, latest().width));
      setDrag(null);
    },
    onPanResponderTerminate: () => setDrag(null),
  }), [latest]);

  const progress = drag ?? (durationSec > 0 ? Math.min(1, pos / durationSec) : 0);
  const busy = !!loader;
  const elapsed = drag !== null ? drag * durationSec : pos;
  // the length rounds, so a 1.9 s note reads 0:02 before and after it's sent
  const time = playing || elapsed > 0 ? voiceTime(elapsed) : voiceTime(Math.round(durationSec));
  const mine = senderId === 'me';
  const heard = mine || wasPlayed;
  const boxWidth = useBubbleWidth(268);
  const toggle = () => {
    if (!onToggle) return;
    if (!played.has(id)) { played.add(id); setWasPlayed(true); }
    onToggle();
  };
  const thumb = 13;
  // the bubble's own readable colours (plain views don't get them from AppText)
  const ink = useBubbleInk();
  const text = ink?.text ?? colors.text;
  const accent = ink?.accent ?? colors.accentText;

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, width: boxWidth, paddingTop: 2 }}>
      <View style={{ width: 40, alignItems: 'center', justifyContent: 'center' }}>
        {busy ? (
          <MediaLoader state={loader!} size={38} />
        ) : (
          <Pressable onPress={toggle} onLongPress={onLongPress} delayLongPress={350} hitSlop={8} accessibilityRole="button" accessibilityLabel={playing ? t('bubble.pauseVoice') : t('bubble.playVoice')}>
            {playing ? <Pause size={26} color={text} fill={text} /> : <Play size={26} color={text} fill={text} />}
          </Pressable>
        )}
      </View>

      <View style={{ flex: 1 }}>
        <View
          ref={waveRef}
          {...(busy ? null : scrub.panHandlers)}
          onLayout={(e) => {
            setWidth(e.nativeEvent.layout.width);
            waveRef.current?.measureInWindow((x) => setLeft(x));
          }}
        >
          <Pressable
            disabled={busy}
            onPressIn={() => waveRef.current?.measureInWindow((x) => setLeft(x))}
            onPress={(e) => onSeek?.(seekFraction(e.nativeEvent.locationX, width))}
            onLongPress={onLongPress}
            delayLongPress={350}
            accessibilityRole="adjustable"
            accessibilityLabel={t('bubble.voicePosition')}
            accessibilityValue={{ text: t('bubble.timeOf', { elapsed: voiceTime(elapsed), total: voiceTime(durationSec) }) }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => onSeek?.(Math.max(0, Math.min(1, progress + (e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1))))}
            style={{ height: 32, justifyContent: 'center' }}
          >
            <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 32 }}>
              {wave.map((h, i) => (
                <View key={i} style={{ width: 3, height: Math.max(4, h * 26), borderRadius: 2, backgroundColor: (i + 0.5) / wave.length <= progress ? accent : rgba(text, 0.4) }} />
              ))}
            </View>
            {/* the dot you drag */}
            <View pointerEvents="none" style={{ position: 'absolute', left: Math.max(0, progress * width - thumb / 2), width: thumb, height: thumb, borderRadius: thumb / 2, backgroundColor: accent, borderWidth: 2, borderColor: bubbleColor, opacity: busy ? 0.5 : 1 }} />
          </Pressable>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 1 }}>
          <AppText style={{ fontSize: 11.5, fontFamily: fonts.regular }} color={colors.textSecondary}>{time}</AppText>
          {meta}
        </View>
      </View>

      {playing || speed !== 1 ? (
        <Pressable
          onPress={onSpeed}
          accessibilityRole="button"
          accessibilityLabel={t('bubble.playbackSpeed', { speed: `${speed}x` })}
          style={{ width: 46, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: speed === 1 ? rgba(text, 0.12) : colors.accent }}
        >
          <AppText style={{ fontFamily: fonts.bold, fontSize: 12.5 }} color={speed === 1 ? text : inkOn(colors.accent)}>{`${speed}×`}</AppText>
        </Pressable>
      ) : (
        <View accessibilityLabel={mine ? t('bubble.yourVoice') : t('common.voiceMessage')}>
          <Avatar id={senderId} size={46} bg={bubbleColor} />
          {/* mic badge: accent until it has been played, grey after */}
          <View style={{ position: 'absolute', left: -4, bottom: -2, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: bubbleColor }}>
            <Mic size={14} color={heard && !mine ? ink?.secondary ?? colors.textSecondary : accent} strokeWidth={2.6} />
          </View>
        </View>
      )}
    </View>
  );
}
