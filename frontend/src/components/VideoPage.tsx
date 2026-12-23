import React, { useEffect } from 'react';
import { Pressable } from 'react-native';
import type { VideoPlayer } from 'expo-video';
import { AppText } from '@/components/AppText';
import { getVideoKit } from '@/lib/videoKit';
import { colors } from '@/theme';

function setupVideo(p: VideoPlayer) {
  p.loop = false;
}
function setupGif(p: VideoPlayer) {
  p.loop = true;
  p.muted = true;
}
function playing(p: VideoPlayer, on: boolean) {
  if (on) p.play();
  else p.pause();
}

/** One video in the full-screen viewer: plays while it is the page on screen (pauses when swiped away), with the
 *  system controls. A GIF loops silently and a tap shows / hides the viewer's bars. */
export function VideoPage({ uri, gif, active, width, height, onTap }: { uri: string; gif?: boolean; active: boolean; width: number; height: number; onTap: () => void }) {
  const kit = getVideoKit();
  if (!kit) {
    return (
      <Pressable onPress={onTap} style={{ width, height, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>Playing videos needs the latest version of PingUp.</AppText>
      </Pressable>
    );
  }
  return <Player kit={kit} uri={uri} gif={gif} active={active} width={width} height={height} onTap={onTap} />;
}

function Player({ kit, uri, gif, active, width, height, onTap }: { kit: NonNullable<ReturnType<typeof getVideoKit>>; uri: string; gif?: boolean; active: boolean; width: number; height: number; onTap: () => void }) {
  const { VideoView, useVideoPlayer } = kit;
  const player = useVideoPlayer(uri, gif ? setupGif : setupVideo);
  useEffect(() => playing(player, active), [player, active]);
  if (gif) {
    return (
      <Pressable onPress={onTap} style={{ width, height }} accessibilityLabel="GIF">
        <VideoView player={player} nativeControls={false} contentFit="contain" style={{ width, height }} />
      </Pressable>
    );
  }
  return (
    // the strips above / below the video hide or show the viewer's bars (the video itself keeps its own controls)
    <Pressable onPress={onTap} style={{ width, height }} accessibilityLabel="Video. Tap the edges to show or hide the controls">
      <VideoView player={player} nativeControls contentFit="contain" style={{ width, height: height - 120, marginTop: 60 }} />
    </Pressable>
  );
}
