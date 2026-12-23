import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, View, useAnimatedValue, type StyleProp, type ViewStyle } from 'react-native';
import { Circle, Gauge, MonitorUp, Signal, SignalLow, SignalMedium, Square, X } from 'lucide-react-native';
import type { ActiveCall } from '@/data/types';
import { firstName } from '@/data/people';
import { DEV_BUILD_NOTICE, rtcAvailable, screenShareSupported } from '@/lib/features';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { recordingLabel } from '@/lib/rtc/recording';
import { useApp } from '@/store/AppStore';
import { fonts } from '@/theme';
import { callColors } from '@/lib/callsTheme';
import { AppText } from './AppText';

const Q = {
  good: { label: 'Good', color: '#34D399', icon: Signal },
  fair: { label: 'Fair', color: '#FBBF24', icon: SignalMedium },
  poor: { label: 'Poor', color: '#F87171', icon: SignalLow },
} as const;

/** Live network quality (from WebRTC stats) — shown only while media is actually flowing. */
export function QualityPill() {
  const e = useCallEngine();
  if (!e.callId) return null;
  if (e.reconnecting) {
    return (
      <View accessibilityLabel="Reconnecting" accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
        <SignalLow size={13} color="#FBBF24" />
        <AppText variant="caption" color="#FBBF24" style={{ fontFamily: fonts.semibold, fontSize: 12 }}>Reconnecting…</AppText>
      </View>
    );
  }
  const q = Q[e.quality];
  const Icon = q.icon;
  return (
    <View accessibilityLabel={`Network ${q.label}`} accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
      <Icon size={13} color={q.color} />
      <AppText variant="caption" color={q.color} style={{ fontFamily: fonts.semibold, fontSize: 12 }}>{q.label}</AppText>
    </View>
  );
}

/** Red "Recording" pill on BOTH phones, with Stop (mine) or Decline (theirs). Never hidden. */
export function RecordingBanner({ call, style }: { call: ActiveCall; style?: StyleProp<ViewStyle> }) {
  const { callControls } = useApp();
  const pulse = useAnimatedValue(1);
  const on = !!call.recording;
  useEffect(() => {
    if (!on) return;
    const a = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.3, duration: 700, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
    ]));
    a.start();
    return () => a.stop();
  }, [on, pulse]);
  const label = recordingLabel(call.recording, firstName(call.personId));
  if (!label) return null;
  const mine = call.recording?.by === 'me';
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'center', paddingLeft: 12, paddingRight: 4, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(220,38,38,0.92)' }, style]} accessibilityLiveRegion="assertive" accessibilityLabel={label}>
      <Animated.View style={{ opacity: pulse }}><Circle size={10} color="#fff" fill="#fff" /></Animated.View>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 13 }} color="#fff">{label}</AppText>
      <Pressable
        onPress={() => (mine ? callControls.stopRecording() : callControls.declineRecording())}
        accessibilityRole="button"
        accessibilityLabel={mine ? 'Stop recording' : 'Decline recording — stops it and deletes the file'}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: pressed ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.22)' })}
      >
        {mine ? <Square size={11} color="#fff" fill="#fff" /> : <X size={13} color="#fff" />}
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5 }} color="#fff">{mine ? 'Stop' : 'Decline'}</AppText>
      </Pressable>
    </View>
  );
}

/** "Priya is sharing their screen" / "Video paused to save data" notices. */
export function CallNotices({ call }: { call: ActiveCall }) {
  const colors = callColors();
  const name = firstName(call.personId);
  const lines: string[] = [];
  if (call.screenShare === 'peer') lines.push(`${name} is sharing their screen`);
  if (call.screenShare === 'me') lines.push('You’re sharing your screen');
  if (call.peerVideoPaused && call.media === 'video') lines.push(`${name} paused their video`);
  if (call.lowData) lines.push('Low data mode · audio first');
  if (!lines.length) return null;
  return (
    <View style={{ alignItems: 'center', gap: 6 }}>
      {lines.map((l) => (
        <View key={l} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.7)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
          {l.includes('screen') ? <MonitorUp size={13} color={colors.accentText} /> : <Gauge size={13} color={colors.accentText} />}
          <AppText variant="caption" color="#fff">{l}</AppText>
        </View>
      ))}
    </View>
  );
}

/** Actions shared by voice and video calls: Record (consented) and Low data / audio-only. */
export function useCallActions(call: ActiveCall | null) {
  const { callControls, toast } = useApp();
  const busy = useRef(false);
  const connected = call?.phase === 'connected';
  return {
    connected,
    recording: !!call?.recording,
    lowData: !!call?.lowData,
    sharing: call?.screenShare === 'me',
    /** Add participant: the picker opens once the call is connected (adding makes it a group call) */
    canAddPeople() {
      if (!call) return false;
      if (!connected) { toast('People can be added once the call connects'); return false; }
      return true;
    },
    async toggleRecord() {
      if (!call || busy.current) return;
      if (!connected) return toast('Recording can start once the call connects');
      if (call.recording?.by === 'me') return callControls.stopRecording();
      if (call.recording?.by === 'peer') return toast(`${firstName(call.personId)} is already recording`);
      busy.current = true;
      await callControls.startRecording('manual');
      busy.current = false;
    },
    async toggleLowData() {
      if (!call) return;
      const next = !call.lowData;
      callControls.setMediaState(call.media === 'video' && !next && !callEngine.getState().cameraOff, next);
      await callEngine.setLowData(next);
      toast(next ? 'Low data mode on · video paused' : 'Low data mode off');
    },
    async toggleShare() {
      if (!call || busy.current) return;
      if (call.media !== 'video') return toast('Screen sharing works in video calls');
      if (!screenShareSupported) return toast(rtcAvailable ? 'Screen sharing is available on Android' : DEV_BUILD_NOTICE);
      if (!connected) return toast('Screen sharing can start once the call connects');
      busy.current = true;
      try {
        if (call.screenShare === 'me') {
          await callEngine.stopScreenShare();
          await callControls.shareScreen(false);
        } else if (call.screenShare === 'peer') {
          toast(`${firstName(call.personId)} is already sharing`);
        } else if (await callEngine.startScreenShare()) {
          if (!(await callControls.shareScreen(true))) await callEngine.stopScreenShare();
        } else {
          toast('Screen sharing was cancelled');
        }
      } finally {
        busy.current = false;
      }
    },
  };
}

type RTCViewType = typeof import('react-native-webrtc').RTCView;
let RTCViewImpl: RTCViewType | null = null;
/** Live video surface (development build); `null` in Expo Go so callers keep their illustration. */
export function RtcVideo({ url, mirror, style, fit = 'cover' }: { url: string | null; mirror?: boolean; style?: StyleProp<ViewStyle>; fit?: 'cover' | 'contain' }) {
  if (!url || !rtcAvailable) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  RTCViewImpl ??= (require('react-native-webrtc') as typeof import('react-native-webrtc')).RTCView;
  const V = RTCViewImpl;
  return <V streamURL={url} mirror={mirror} objectFit={fit} style={style as never} zOrder={mirror ? 1 : 0} />;
}
