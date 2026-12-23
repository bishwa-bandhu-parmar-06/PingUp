import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronDown, Disc, Gauge, Lock, MicOff, Phone, UserPlus, Video, Volume2, type LucideIcon } from 'lucide-react-native';
import { AddCallPeople } from '@/components/AddCallPeople';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { CallTimer, PulseRing } from '@/components/Feedback';
import { CallNotices, QualityPill, RecordingBanner, useCallActions } from '@/components/CallExtras';
import { IconButton } from '@/components/IconButton';
import { DEV_BUILD_NOTICE, rtcAvailable } from '@/lib/features';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { getPerson } from '@/data/people';
import { useCallSession } from '@/lib/useCallSession';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { fonts } from '@/theme';
import { CallStatusBar, callColors } from '@/lib/callsTheme';

function Control({ icon: Icon, label, on, onPress }: { icon: LucideIcon; label: string; on: boolean; onPress: () => void }) {
  const colors = callColors();
  return (
    <Pressable onPress={onPress} style={{ flex: 1, alignItems: 'center', gap: 8 }} accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel={label}>
      <View style={{ width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? colors.text : 'rgba(255,255,255,0.08)' }}>
        <Icon size={24} color={on ? '#111' : colors.text} />
      </View>
      <AppText variant="caption" color={colors.textSecondary}>{label}</AppText>
    </Pressable>
  );
}

/** Minimise: back to whatever was underneath, or the Calls tab after a cold start. */
const leave = () => (router.canGoBack() ? router.back() : router.replace('/calls'));

/** 17 · Active 1-to-1 voice call. */
export default function VoiceCall() {
  const colors = callColors();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const p = getPerson(safeId(id) ?? 'priya');
  const call = useCallSession(p.id, 'voice', 272);
  const insets = useSafeAreaInsets();
  const { state, toast, setCall, callControls } = useApp();
  // speaker / mute live in the call engine, so minimising and reopening the screen shows the truth
  const { speaker, muted, remoteVideo } = useCallEngine();
  const actions = useCallActions(call.call);
  const [switching, setSwitching] = useState(false);
  const [adding, setAdding] = useState(false);
  /** "Not now" on the other person's video: don't ask again for this call */
  const [declinedVideo, setDeclinedVideo] = useState<string | null>(null);
  /** Voice → video in a live call: adds the camera track, renegotiates, and tells the other person. */
  const toVideo = async () => {
    const c = call.call;
    if (!state.live || !c) return router.replace({ pathname: '/call/video', params: { id: p.id } });
    if (c.phase !== 'connected') return toast('Video can be turned on once the call connects');
    if (!rtcAvailable) return toast(DEV_BUILD_NOTICE);
    if (switching) return;
    setSwitching(true);
    try {
      const r = await callEngine.upgradeToVideo();
      if (r === 'unavailable') return toast('The call is still connecting — try again in a moment');
      if (r === 'camera') return; // explained by CallMediaHost (with a Settings shortcut)
      setCall({ ...c, media: 'video' });
      callControls.setMediaState(!c.lowData, !!c.lowData);
      router.replace({ pathname: '/call/video', params: { id: p.id } });
    } finally {
      setSwitching(false);
    }
  };
  const peerAsksVideo = !!call.call && call.call.media === 'voice' && remoteVideo && declinedVideo !== call.call.callId;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <CallStatusBar />
      <LinearGradient colors={['rgba(139,30,63,0.6)', 'rgba(139,30,63,0)']} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 0.6 }} style={StyleSheet.absoluteFill} />
      <View style={{ paddingTop: insets.top + 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8 }}>
        <IconButton color={colors.text} icon={ChevronDown} label="Minimise" onPress={leave} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Lock size={13} color={colors.textSecondary} />
          <AppText variant="caption" color={colors.textSecondary}>Encrypted call</AppText>
        </View>
        {/* adding people turns this call into a group call (up to 4) */}
        <IconButton color={colors.text} icon={UserPlus} label="Add participant" onPress={() => { if (actions.canAddPeople()) setAdding(true); }} />
      </View>

      <View style={{ alignItems: 'center', marginTop: 56 }}>
        <View style={{ alignItems: 'center', justifyContent: 'center', width: 140, height: 140 }}>
          <PulseRing size={140} />
          <PulseRing size={140} delay={1200} />
          <Avatar id={p.id} size={136} />
        </View>
        <AppText color={colors.text} variant="h1" style={{ fontSize: 28, marginTop: 36, paddingHorizontal: 24, textAlign: 'center' }} numberOfLines={2} adjustsFontSizeToFit>{p.name}</AppText>
        {call.label ? (
          <AppText color={colors.textSecondary} style={{ fontFamily: fonts.medium, fontSize: 16, marginTop: 8 }} accessibilityLiveRegion="polite">{call.label}</AppText>
        ) : (
          <CallTimer since={call.startedAt} color={colors.textSecondary} style={{ fontFamily: fonts.medium, fontSize: 16, marginTop: 8 }} />
        )}
        {call.call && call.phase === 'connected' && !rtcAvailable ? <AppText variant="caption" color="rgba(255,255,255,0.6)" style={{ textAlign: 'center', marginTop: 6, paddingHorizontal: 24 }}>Call connected · live audio/video needs a development build (not Expo Go)</AppText> : null}
        <View style={{ marginTop: 12, gap: 8, alignItems: 'center' }}>
          <QualityPill />
          {call.call ? <RecordingBanner call={call.call} /> : null}
          {call.call ? <CallNotices call={call.call} /> : null}
        </View>
        {peerAsksVideo ? (
          <View accessibilityLiveRegion="polite" style={{ marginTop: 14, marginHorizontal: 24, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 18, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border, alignItems: 'center', gap: 10 }}>
            <AppText color={colors.text} style={{ fontFamily: fonts.medium, textAlign: 'center' }}>{p.name} turned on video</AppText>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable onPress={() => setDeclinedVideo(call.call?.callId ?? null)} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: pressed ? colors.pressedStrong : colors.pressed })}>
                <AppText color={colors.text} style={{ fontFamily: fonts.semibold }}>Not now</AppText>
              </Pressable>
              <Pressable onPress={() => void toVideo()} disabled={switching} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: pressed ? colors.accentHover : colors.accent })}>
                <Video size={16} color={colors.white} />
                <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>Switch to video</AppText>
              </Pressable>
            </View>
          </View>
        ) : null}
        {muted ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 }}>
            <MicOff size={13} color={colors.danger} />
            <AppText variant="caption" color={colors.danger}>You’re muted</AppText>
          </View>
        ) : null}
      </View>

      <View style={{ flex: 1 }} />
      <View style={{ backgroundColor: 'rgba(24,24,29,0.92)', borderTopLeftRadius: 30, borderTopRightRadius: 30, borderTopWidth: 1, borderColor: colors.border, paddingHorizontal: 20, paddingTop: 26, paddingBottom: insets.bottom + 28 }}>
        <View style={{ flexDirection: 'row' }}>
          <Control icon={Volume2} label="Speaker" on={speaker} onPress={() => callEngine.setSpeaker(!speaker)} />
          <Control icon={Video} label={switching ? 'Opening…' : 'Video'} on={false} onPress={() => void toVideo()} />
          <Control icon={MicOff} label="Mute" on={muted} onPress={() => callEngine.setMuted(!muted)} />
        </View>
        <View style={{ flexDirection: 'row', marginTop: 18 }}>
          <Control icon={Disc} label={actions.recording && call.call?.recording?.by === 'me' ? 'Stop rec.' : 'Record'} on={!!call.call?.recording} onPress={() => void actions.toggleRecord()} />
          <Control icon={Gauge} label="Low data" on={actions.lowData} onPress={() => void actions.toggleLowData()} />
        </View>
        <View style={{ alignItems: 'center', marginTop: 30 }}>
          <Pressable
            onPress={call.end}
            accessibilityLabel="End call"
            style={({ pressed }) => ({ width: 72, height: 72, borderRadius: 36, backgroundColor: pressed ? '#F2555A' : colors.endCall, alignItems: 'center', justifyContent: 'center', shadowColor: colors.endCall, shadowOpacity: 0.6, shadowRadius: 16, elevation: 8 })}
          >
            <Phone size={30} color="#fff" style={{ transform: [{ rotate: '135deg' }] }} />
          </Pressable>
        </View>
      </View>
      <AddCallPeople visible={adding} peerId={p.id} onClose={() => setAdding(false)} />
    </View>
  );
}
