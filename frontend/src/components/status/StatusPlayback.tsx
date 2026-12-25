import React, { useEffect } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import type { VideoPlayer } from 'expo-video';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { AppText } from '@/components/AppText';
import { useLatest } from '@/components/editor/EditCanvas';
import { t } from '@/i18n';
import { getVideoKit } from '@/lib/videoKit';
import { colors } from '@/theme';
import { VoiceCard, VoicePlayer } from './VoiceStatus';

/** told true while the file is loading (or stalled), false once it can play */
type OnLoading = (loading: boolean) => void;
type Kit = NonNullable<ReturnType<typeof getVideoKit>>;

function setup(p: VideoPlayer) {
  p.loop = true;
}
function sync(p: VideoPlayer, play: boolean, muted: boolean) {
  p.muted = muted;
  if (play) p.play();
  else p.pause();
}

/** A video status filling the screen: loops while shown, pauses with the viewer (typing a reply, the reaction
 *  tray), follows the viewer's sound button. The composer uses it as the preview. */
export function StatusVideo({ uri, paused, muted, label = t('status.videoStatus'), overlayUrl, onLoading }: { onLoading?: OnLoading; uri: string; paused?: boolean; muted?: boolean; label?: string; /** stickers / text / drawing (PNG, the video's shape) */ overlayUrl?: string }) {
  const kit = getVideoKit();
  const noKit = !kit;
  useEffect(() => { if (noKit) onLoading?.(false); }, [noKit, onLoading]);
  if (!kit) {
    return (
      <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', padding: 32 }]}>
        <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('status.videosNeedUpdate')}</AppText>
      </View>
    );
  }
  return (
    <>
      <Video kit={kit} uri={uri} paused={!!paused} muted={!!muted} label={label} onLoading={onLoading} />
      {overlayUrl ? <Image source={{ uri: overlayUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityIgnoresInvertColors /> : null}
    </>
  );
}

function Video({ kit, uri, paused, muted, label, onLoading }: { onLoading?: OnLoading; kit: Kit; uri: string; paused: boolean; muted: boolean; label: string }) {
  const { VideoView, useVideoPlayer } = kit;
  const player = useVideoPlayer(uri, setup);
  useEffect(() => sync(player, !paused, muted), [player, paused, muted]);
  const tell = useLatest(onLoading);
  useEffect(() => {
    const on = (s: string) => tell()?.(s === 'loading' || s === 'idle');
    on(player.status);
    const sub = player.addListener('statusChange', (e) => on(e.status));
    return () => sub.remove();
  }, [player, tell]);
  return <VideoView player={player} nativeControls={false} contentFit="contain" style={StyleSheet.absoluteFill} accessibilityLabel={label} />;
}

/** A voice status in the viewer: the owner's colour, their photo + mic, and the player (plays by itself). */
export function StatusVoice({ uri, personId, durationSec, background, paused, muted, seed, onLoading }: { onLoading?: OnLoading; uri: string; personId: string; durationSec: number; background?: string; paused?: boolean; muted?: boolean; seed: string }) {
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: background ?? '#5B3FD9', justifyContent: 'center' }]}>
      <VoiceCard personId={personId}>
        <VoicePlayer uri={uri} durationSec={durationSec} seed={seed} autoPlay paused={paused} muted={muted} onLoading={onLoading} />
      </VoiceCard>
    </View>
  );
}

/** A status's song: plays the chosen part on a loop (the editor while you edit, the viewer while the status is on
 *  screen). Draws nothing. */
export function StatusMusicLoop({ music, paused, muted, onLoading }: { onLoading?: OnLoading; music: { uri?: string; url?: string; startSec: number; durationSec: number }; paused?: boolean; muted?: boolean }) {
  const src = music.uri ?? music.url ?? null;
  const player = useAudioPlayer(src, { updateInterval: 200 });
  const status = useAudioPlayerStatus(player);
  const end = music.startSec + music.durationSec;
  useEffect(() => { onLoading?.(!status.isLoaded); }, [status.isLoaded, onLoading]);
  useEffect(() => {
    if (status.isLoaded && (status.currentTime >= end - 0.15 || status.didJustFinish)) void player.seekTo(music.startSec);
  }, [status.isLoaded, status.currentTime, status.didJustFinish, end, music.startSec, player]);
  useEffect(() => {
    if (!status.isLoaded) return;
    if (paused) {
      player.pause();
      return;
    }
    void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    if (status.currentTime < music.startSec - 0.5 || status.currentTime > end) void player.seekTo(music.startSec);
    player.play();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only start / stop on these
  }, [status.isLoaded, paused, player, music.startSec, end]);
  useEffect(() => setMutedAudio(player, !!muted), [player, muted]);
  return null;
}
function setMutedAudio(p: { muted: boolean }, m: boolean) {
  p.muted = m;
}
