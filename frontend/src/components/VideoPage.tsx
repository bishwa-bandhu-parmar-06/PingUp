import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Animated, Pressable, StyleSheet, View, useAnimatedValue } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import type { VideoPlayer } from 'expo-video';
import { FastForward, Pause, Play, RotateCcw, RotateCw, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { getVideoKit } from '@/lib/videoKit';
import { clipTime, seekTo } from '@/lib/videoMath';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** the buttons leave the picture this long after the last tap */
const HIDE_MS = 2500;
/** press and hold a playing video: it plays this fast until the finger lifts (like Instagram / YouTube) */
export const HOLD_SPEED = 2;
const speed = (p: VideoPlayer, rate: number) => { try { p.playbackRate = rate; } catch { /* the player was released */ } };

function setupVideo(p: VideoPlayer) {
  p.loop = false;
  p.timeUpdateEventInterval = 0.25;
}
function setupGif(p: VideoPlayer) {
  p.loop = true;
  p.muted = true;
}
function playing(p: VideoPlayer, on: boolean) {
  if (on) p.play();
  else p.pause();
}
function jump(p: VideoPlayer, sec: number) {
  p.currentTime = sec;
}

interface PageProps {
  uri: string; active: boolean; width: number; height: number;
  /** a tap on the video: the viewer's bars and these controls show / hide together */
  onTap: () => void;
  bars: boolean; setBars: (on: boolean) => void;
  /** something is open or being typed: nothing hides by itself */
  hold: boolean;
  /** height of the viewer's bottom bar */
  bottom: number;
}

/** One video in the full-screen viewer: plays while it is the page on screen (pauses when swiped away). Its buttons
 *  hide by themselves while it plays. A GIF loops silently, without buttons. */
export function VideoPage({ gif, ...p }: PageProps & { gif?: boolean }) {
  const kit = getVideoKit();
  if (!kit) {
    return (
      <Pressable onPress={p.onTap} style={{ width: p.width, height: p.height, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('msgScreens.playVideoNeedsUpdate')}</AppText>
      </Pressable>
    );
  }
  return gif ? <Gif kit={kit} {...p} /> : <Player kit={kit} {...p} />;
}

type Kit = NonNullable<ReturnType<typeof getVideoKit>>;

function Gif({ kit, uri, active, width, height, onTap }: PageProps & { kit: Kit }) {
  const { VideoView, useVideoPlayer } = kit;
  const player = useVideoPlayer(uri, setupGif);
  useEffect(() => playing(player, active), [player, active]);
  return (
    <Pressable onPress={onTap} style={{ width, height }} accessibilityLabel="GIF">
      <VideoView player={player} nativeControls={false} contentFit="contain" style={{ width, height }} />
    </Pressable>
  );
}

function Player({ kit, uri, active, width, height, onTap, bars, setBars, hold, bottom }: PageProps & { kit: Kit }) {
  const { VideoView, useVideoPlayer } = kit;
  const player = useVideoPlayer(uri, setupVideo);
  const [on, setOn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [ended, setEnded] = useState(false);
  const [time, setTime] = useState(0);
  const [total, setTotal] = useState(0);
  /** where the finger is on the position line */
  const [drag, setDrag] = useState<number | null>(null);
  /** changes with every button press: the buttons stay a little longer */
  const [used, setUsed] = useState(0);
  /** held down: playing at 2× */
  const [fast, setFast] = useState(false);
  // only while it plays; lifting the finger (or leaving the page) goes back to normal speed
  const holdFast = (want: boolean) => {
    if (want && !on) return;
    speed(player, want ? HOLD_SPEED : 1);
    setFast(want);
  };
  useEffect(() => { if (!active) speed(player, 1); }, [active, player]);

  useEffect(() => playing(player, active), [player, active]);
  useEffect(() => {
    const onStatus = (status: string) => {
      setLoading(status === 'loading' || status === 'idle');
      if (status === 'readyToPlay' && player.duration > 0) setTotal(player.duration);
    };
    // it may have become ready before anyone listened
    onStatus(player.status);
    const subs = [
      player.addListener('playingChange', (e) => { setOn(e.isPlaying); if (e.isPlaying) setEnded(false); }),
      player.addListener('statusChange', (e) => onStatus(e.status)),
      player.addListener('timeUpdate', (e) => setTime(e.currentTime)),
      player.addListener('playToEnd', () => { setEnded(true); setBars(true); }),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [player, setBars]);

  useEffect(() => {
    if (!active || !bars || !on || hold || drag !== null) return;
    const timer = setTimeout(() => setBars(false), HIDE_MS);
    return () => clearTimeout(timer);
  }, [active, bars, on, hold, drag, used, setBars]);

  const fade = useAnimatedValue(bars ? 1 : 0);
  useEffect(() => {
    Animated.timing(fade, { toValue: bars ? 1 : 0, duration: 180, useNativeDriver: true }).start();
  }, [bars, fade]);

  const go = (sec: number) => {
    const to = seekTo(sec, total);
    jump(player, to);
    setTime(to);
    if (to < total) setEnded(false);
    setUsed((n) => n + 1);
  };
  const toggle = () => {
    setUsed((n) => n + 1);
    if (ended) {
      setEnded(false);
      setTime(0);
      player.replay();
      player.play();
    } else playing(player, !on);
  };

  const shown = drag ?? time;
  return (
    <View style={{ width, height }}>
      <Pressable
        onPress={onTap} onLongPress={() => holdFast(true)} onPressOut={() => holdFast(false)} delayLongPress={350}
        style={StyleSheet.absoluteFill} accessibilityLabel={t('msgScreens.videoA11y')}
      >
        <VideoView player={player} nativeControls={false} contentFit="contain" style={{ width, height }} />
      </Pressable>
      {fast && active ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 96, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.6)' }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.white}>{`${HOLD_SPEED}×`}</AppText>
          <FastForward size={14} color={colors.white} fill={colors.white} />
        </View>
      ) : null}
      <Animated.View pointerEvents={bars ? 'box-none' : 'none'} importantForAccessibility={bars ? 'auto' : 'no-hide-descendants'} style={[StyleSheet.absoluteFill, { opacity: fade }]}>
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 28 }]}>
          <RoundButton icon={RotateCcw} label={t('msgScreens.videoBack10')} text="10" onPress={() => go(time - 10)} />
          {loading ? (
            <View style={{ width: 68, height: 68, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.white} size="large" /></View>
          ) : <RoundButton icon={on ? Pause : Play} big label={t(on ? 'msgScreens.videoPause' : 'msgScreens.videoPlay')} onPress={toggle} />}
          <RoundButton icon={RotateCw} label={t('msgScreens.videoForward10')} text="10" onPress={() => go(time + 10)} />
        </View>
        {total > 0 ? (
          <View style={{ position: 'absolute', left: 10, right: 10, bottom, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, borderRadius: 20, backgroundColor: 'rgba(0,0,0,0.45)' }}>
            <TimeText sec={shown} />
            <SeekLine at={shown / total} onDrag={(f) => setDrag(f === null ? null : f * total)} onSeek={(f) => { setDrag(null); go(f * total); }} onStep={(d) => go(time + d)} label={`${clipTime(shown)} / ${clipTime(total)}`} />
            <TimeText sec={total} />
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
}

const TimeText = ({ sec }: { sec: number }) => (
  <AppText style={{ fontFamily: fonts.medium, fontSize: 13, minWidth: 34, textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 3 }} color={colors.white}>{clipTime(sec)}</AppText>
);

function RoundButton({ icon: Icon, label, text, big, onPress }: { icon: LucideIcon; label: string; text?: string; big?: boolean; onPress: () => void }) {
  const size = big ? 68 : 50;
  return (
    <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? 'rgba(0,0,0,0.7)' : 'rgba(0,0,0,0.45)' })}>
      <Icon size={big ? 32 : 34} strokeWidth={big ? 2 : 1.6} color={colors.white} fill={big ? colors.white : 'none'} />
      {text ? <AppText style={{ position: 'absolute', fontFamily: fonts.bold, fontSize: 10, lineHeight: 13 }} color={colors.white}>{text}</AppText> : null}
    </Pressable>
  );
}

/** The position line: tap or drag anywhere on it. A native gesture, so it doesn't swipe to the next photo. */
function SeekLine({ at, onDrag, onSeek, onStep, label }: { at: number; onDrag: (f: number | null) => void; onSeek: (f: number) => void; onStep: (sec: number) => void; label: string }) {
  const [w, setW] = useState(0);
  const f = Math.max(0, Math.min(1, at || 0));
  const gesture = useMemo(() => {
    const frac = (x: number) => (w > 0 ? Math.max(0, Math.min(1, x / w)) : 0);
    return Gesture.Pan()
      .runOnJS(true)
      .minDistance(0)
      .hitSlop({ vertical: 8 })
      .onBegin((e) => onDrag(frac(e.x)))
      .onUpdate((e) => onDrag(frac(e.x)))
      .onFinalize((e, ok) => (ok ? onSeek(frac(e.x)) : onDrag(null)));
  }, [w, onDrag, onSeek]);
  return (
    <GestureDetector gesture={gesture}>
      <View
        collapsable={false}
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={t('msgScreens.videoPosition')}
        accessibilityValue={{ text: label }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => onStep(e.nativeEvent.actionName === 'increment' ? 10 : -10)}
        style={{ flex: 1, height: 40, justifyContent: 'center' }}
      >
        <View style={{ height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)' }}>
          <View style={{ width: `${f * 100}%`, height: 3, borderRadius: 2, backgroundColor: colors.white }} />
        </View>
        <View pointerEvents="none" style={{ position: 'absolute', left: f * w - 7, width: 14, height: 14, borderRadius: 7, backgroundColor: colors.white }} />
      </View>
    </GestureDetector>
  );
}
