import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bluetooth, ChevronDown, Disc, Gauge, Lock, MicOff, Phone, UserPlus, Video, Volume2, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { CallTimer, PulseRing } from '@/components/Feedback';
import { CallNotices, QualityPill, RecordingBanner, useCallActions } from '@/components/CallExtras';
import { IconButton } from '@/components/IconButton';
import { rtcAvailable } from '@/lib/features';
import { callEngine } from '@/lib/rtc';
import { getPerson } from '@/data/people';
import { useCallSession } from '@/lib/useCallSession';
import { safeId } from '@/lib/validation';
import { colors, fonts } from '@/theme';

function Control({ icon: Icon, label, on, onPress }: { icon: LucideIcon; label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={{ flex: 1, alignItems: 'center', gap: 8 }} accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel={label}>
      <View style={{ width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? colors.text : 'rgba(255,255,255,0.08)' }}>
        <Icon size={24} color={on ? '#111' : colors.text} />
      </View>
      <AppText variant="caption" color={colors.textSecondary}>{label}</AppText>
    </Pressable>
  );
}

/** 17 · Active 1-to-1 voice call. */
export default function VoiceCall() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const p = getPerson(safeId(id) ?? 'priya');
  const call = useCallSession(p.id, 'voice', 272);
  const insets = useSafeAreaInsets();
  const [speaker, setSpeaker] = useState(true);
  const [muted, setMuted] = useState(false);
  const [bt, setBt] = useState(true);
  const actions = useCallActions(call.call);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LinearGradient colors={['rgba(139,30,63,0.6)', 'rgba(139,30,63,0)']} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 0.6 }} style={StyleSheet.absoluteFill} />
      <View style={{ paddingTop: insets.top + 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8 }}>
        <IconButton icon={ChevronDown} label="Minimise" onPress={() => router.back()} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Lock size={13} color={colors.textSecondary} />
          <AppText variant="caption" color={colors.textSecondary}>Encrypted call</AppText>
        </View>
        <IconButton icon={UserPlus} label="Add participant" onPress={() => router.push('/create-group')} />
      </View>

      <View style={{ alignItems: 'center', marginTop: 56 }}>
        <View style={{ alignItems: 'center', justifyContent: 'center', width: 140, height: 140 }}>
          <PulseRing size={140} />
          <PulseRing size={140} delay={1200} />
          <Avatar id={p.id} size={136} />
        </View>
        <AppText variant="h1" style={{ fontSize: 28, marginTop: 36, paddingHorizontal: 24, textAlign: 'center' }} numberOfLines={2} adjustsFontSizeToFit>{p.name}</AppText>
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
        {bt && !call.call ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 16, backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 }}>
            <Bluetooth size={13} color={colors.accentText} />
            <AppText variant="caption" color={colors.textSecondary}>Connected to boAt Airdopes</AppText>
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
          <Control icon={Volume2} label="Speaker" on={speaker} onPress={() => setSpeaker((v) => !v)} />
          <Control icon={Video} label="Video" on={false} onPress={() => router.replace({ pathname: '/call/video', params: { id: p.id } })} />
          <Control icon={MicOff} label="Mute" on={muted} onPress={() => { setMuted(!muted); callEngine.setMuted(!muted); }} />
          <Control icon={Bluetooth} label="Bluetooth" on={bt} onPress={() => setBt((v) => !v)} />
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
    </View>
  );
}
