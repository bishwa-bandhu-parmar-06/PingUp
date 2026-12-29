import React, { useState } from 'react';
import { Animated, PanResponder, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Maximize2, X } from 'lucide-react-native';
import { getPerson } from '@/data/people';
import { groupCall, useGroupCall, type GroupRoom } from '@/lib/groupCall';
import { usePip } from '@/lib/pip';
import { useCallEngine } from '@/lib/rtc';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { RtcVideo } from './CallExtras';

const W = 112;
const H = 160;
const EDGE = 10;

/** whose video the small window shows in a group call: who's talking, else the first one with video */
export function miniGroupPick(room: Pick<GroupRoom, 'joined' | 'streams' | 'peerMedia' | 'speaking'>, me: string): string | null {
  const hasVideo = (id: string) => id !== me && !!room.streams[id] && !!room.peerMedia[id]?.video;
  if (room.speaking && hasVideo(room.speaking)) return room.speaking;
  return room.joined.find(hasVideo) ?? null;
}

/** WhatsApp-style floating video while a video call is minimised inside the app: drag it, ⤢ goes back, ✕ hides it */
export function CallMiniWindow() {
  const { state } = useApp();
  const pathname = usePathname();
  const engine = useCallEngine();
  const { room } = useGroupCall();
  const inPip = usePip();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  /** the call whose window was closed with ✕: it stays hidden until that call ends */
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  // where the window sits (kept in a plain object so the drag needs no re-render)
  const [drag] = useState(() => {
    const at = { x: width - W - EDGE, y: height - H - insets.bottom - 96 };
    const pos = new Animated.ValueXY(at);
    const from = { x: 0, y: 0 };
    const pan = PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) + Math.abs(g.dy) > 6,
      onPanResponderGrant: () => { from.x = at.x; from.y = at.y; },
      onPanResponderMove: (_, g) => pos.setValue({ x: from.x + g.dx, y: from.y + g.dy }),
      onPanResponderRelease: (_, g) => {
        // snaps to the nearer side, kept inside the screen
        at.x = from.x + g.dx + W / 2 < width / 2 ? EDGE : width - W - EDGE;
        at.y = Math.min(Math.max(from.y + g.dy, insets.top + 48), height - H - insets.bottom - 16);
        Animated.spring(pos, { toValue: { ...at }, useNativeDriver: false, friction: 7 }).start();
      },
    });
    return { pos, handlers: pan.panHandlers };
  });

  const call = state.activeCall;
  const key = call ? `${call.media}:${call.startedAt}` : null;
  if (!call || pathname.startsWith('/call') || inPip || hiddenFor === key) return null;

  let url: string | null = null;
  let rev = 0;
  if (call.media === 'group') {
    const id = room ? miniGroupPick(room, groupCall.myId) : null;
    if (room && id) { url = room.streams[id]; rev = room.videoRev[id] ?? 0; }
  } else if (call.media === 'video' && engine.remoteVideo && engine.remoteUrl) {
    url = engine.remoteUrl;
    rev = engine.remoteRev;
  }
  // voice calls (or no one's camera on): the "tap to return" bar is enough
  if (!url) return null;

  const open = () => router.push({ pathname: call.media === 'group' ? '/call/group' : '/call/video', params: { id: call.personId } });
  return (
    <Animated.View {...drag.handlers} style={{ position: 'absolute', left: 0, top: 0, width: W, height: H, transform: drag.pos.getTranslateTransform(), borderRadius: 14, overflow: 'hidden', backgroundColor: '#000', elevation: 8 }}>
      <Pressable onPress={open} style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={t('onboarding.returnToCall', { name: getPerson(call.personId).name })}>
        <RtcVideo key={`${url}:${rev}`} url={url} overlay style={StyleSheet.absoluteFill} fit="cover" />
      </Pressable>
      <View pointerEvents="box-none" style={{ position: 'absolute', top: 4, left: 4, right: 4, flexDirection: 'row', justifyContent: 'space-between' }}>
        <MiniBtn label={t('callScreen.hideVideo')} onPress={() => setHiddenFor(key)}><X size={15} color="#fff" /></MiniBtn>
        <MiniBtn label={t('onboarding.returnToCall', { name: getPerson(call.personId).name })} onPress={open}><Maximize2 size={14} color="#fff" /></MiniBtn>
      </View>
    </Animated.View>
  );
}

const MiniBtn = ({ label, onPress, children }: { label: string; onPress: () => void; children: React.ReactNode }) => (
  <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel={label}
    style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.5)' }}>
    {children}
  </Pressable>
);
