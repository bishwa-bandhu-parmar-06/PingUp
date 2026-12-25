import React, { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, View, useAnimatedValue, type StyleProp, type ViewStyle } from 'react-native';
import { Circle, Gauge, MonitorUp, Signal, SignalLow, SignalMedium, Square, X } from 'lucide-react-native';
import type { ActiveCall } from '@/data/types';
import { firstName } from '@/data/people';
import { devBuildNotice, rtcAvailable, screenShareSupported } from '@/lib/features';
import { groupCall } from '@/lib/groupCall';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { recordingLabel } from '@/lib/rtc/recording';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { fonts } from '@/theme';
import { callColors } from '@/lib/callsTheme';
import { AppText } from './AppText';
import { askForScreen } from './ShareScreen';

const Q = {
  good: { label: 'callScreen.qGood', color: '#34D399', icon: Signal },
  fair: { label: 'callScreen.qFair', color: '#FBBF24', icon: SignalMedium },
  poor: { label: 'callScreen.qPoor', color: '#F87171', icon: SignalLow },
} as const;

/** Live network quality (from WebRTC stats) — shown only while media is actually flowing. */
export function QualityPill() {
  const e = useCallEngine();
  if (!e.callId) return null;
  if (e.reconnecting) {
    return (
      <View accessibilityLabel={t('callScreen.reconnecting')} accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
        <SignalLow size={13} color="#FBBF24" />
        <AppText variant="caption" color="#FBBF24" style={{ fontFamily: fonts.semibold, fontSize: 12 }}>{t('callScreen.reconnecting')}</AppText>
      </View>
    );
  }
  const q = Q[e.quality];
  const Icon = q.icon;
  return (
    <View accessibilityLabel={t('callScreen.network', { quality: t(q.label) })} accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
      <Icon size={13} color={q.color} />
      <AppText variant="caption" color={q.color} style={{ fontFamily: fonts.semibold, fontSize: 12 }}>{t(q.label)}</AppText>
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
        accessibilityLabel={mine ? t('callScreen.stopRecording') : t('callScreen.declineRecA11y')}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: pressed ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.22)' })}
      >
        {mine ? <Square size={11} color="#fff" fill="#fff" /> : <X size={13} color="#fff" />}
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5 }} color="#fff">{mine ? t('callScreen.stop') : t('callScreen.decline')}</AppText>
      </Pressable>
    </View>
  );
}

/** "Priya is sharing their screen" / "Video paused to save data" notices. */
export function CallNotices({ call }: { call: ActiveCall }) {
  const colors = callColors();
  const name = firstName(call.personId);
  const lines: { text: string; screen?: boolean }[] = [];
  if (call.screenShare === 'peer') lines.push({ text: t('callScreen.sharingScreen', { name }), screen: true });
  if (call.peerVideoPaused && call.media === 'video' && call.screenShare !== 'peer') lines.push({ text: t('callScreen.pausedVideo', { name }) });
  if (call.lowData) lines.push({ text: t('callScreen.lowDataNotice') });
  if (!lines.length) return null;
  return (
    <View style={{ alignItems: 'center', gap: 6 }}>
      {lines.map((l) => (
        <View key={l.text} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.7)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
          {l.screen ? <MonitorUp size={13} color={colors.accentText} /> : <Gauge size={13} color={colors.accentText} />}
          <AppText variant="caption" color="#fff">{l.text}</AppText>
        </View>
      ))}
    </View>
  );
}

/** Actions shared by voice and video calls: Record (consented) and Low data / audio-only. */
export function useCallActions(call: ActiveCall | null) {
  const { callControls, toast } = useApp();
  const busy = useRef(false);
  const [askingShare, setAskingShare] = useState(false);
  const connected = call?.phase === 'connected';
  return {
    connected,
    recording: !!call?.recording,
    lowData: !!call?.lowData,
    sharing: call?.screenShare === 'me',
    /** Add participant: the picker opens once the call is connected (adding makes it a group call) */
    canAddPeople() {
      if (!call) return false;
      if (!connected) { toast(t('callScreen.addAfterConnect')); return false; }
      return true;
    },
    async toggleRecord() {
      if (!call || busy.current) return;
      if (!connected) return toast(t('callScreen.recAfterConnect'));
      if (call.recording?.by === 'me') return callControls.stopRecording();
      if (call.recording?.by === 'peer') return toast(t('callScreen.alreadyRecording', { name: firstName(call.personId) }));
      busy.current = true;
      try {
        await callControls.startRecording('manual');
      } finally {
        busy.current = false;
      }
    },
    async toggleLowData() {
      if (!call) return;
      const next = !call.lowData;
      callControls.setMediaState(!next && !callEngine.getState().cameraOff, next);
      await callEngine.setLowData(next);
      toast(next ? t('callScreen.lowDataOn') : t('callScreen.lowDataOff'));
    },
    async toggleShare() {
      if (!call || busy.current) return;
      if (!screenShareSupported) return toast(rtcAvailable ? t('callScreen.shareAndroid') : devBuildNotice());
      // stopping always works, also on hold
      if (call.screenShare !== 'me' && (!connected || call.heldByMe || call.heldByPeer)) return toast(t('callScreen.shareAfterConnect'));
      if (call.screenShare === 'peer') return toast(t('callScreen.alreadySharing', { name: firstName(call.personId) }));
      // first: only the screen, or the phone's sound too?
      if (call.screenShare !== 'me') return setAskingShare(true);
      busy.current = true;
      try {
        await callEngine.stopScreenShare();
        await callControls.shareScreen(false);
      } finally {
        busy.current = false;
      }
    },
    askingShare,
    closeShare: () => setAskingShare(false),
    async startShare(audio: boolean) {
      if (!call || busy.current) return;
      busy.current = true;
      try {
        if (!(await askForScreen(async () => { await groupCall.stopScreenShare(); return callEngine.startScreenShare({ audio }); }))) return toast(t('callScreen.shareCancelled'));
        // a shared screen makes a voice call a video call: the server shares only in those
        const upgrade = call.media === 'voice';
        if (upgrade) callControls.setMediaState(true, !!call.lowData);
        if (!(await callControls.shareScreen(true))) {
          await callEngine.stopScreenShare();
          if (upgrade) callControls.setMediaState(false, !!call.lowData);
          return;
        }
        if (audio && !callEngine.getState().sharingAudio) toast(t('callScreen.shareNoAudio'));
      } finally {
        busy.current = false;
      }
    },
  };
}

export { RtcVideo } from './RtcVideo';
