import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronDown, Disc, Gauge, VideoOff } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { VideoControls } from '@/components/CallControls';
import { CallNotices, QualityPill, RecordingBanner, RtcVideo, useCallActions } from '@/components/CallExtras';
import { CallTimer, LiveDot } from '@/components/Feedback';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { IconButton } from '@/components/IconButton';
import { PersonScene, looks, type PersonLook } from '@/components/Illustrations';
import { getPerson } from '@/data/people';
import { useCallSession } from '@/lib/useCallSession';
import { safeId } from '@/lib/validation';
import { colors, fonts } from '@/theme';

/** 18 · Active 1-to-1 video call — remote full-bleed, PiP self-view, glass controls. */
export default function VideoCall() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const p = getPerson(safeId(id) ?? 'priya');
  const call = useCallSession(p.id, 'video', 75);
  const insets = useSafeAreaInsets();
  const [camOff, setCamOff] = useState(false);
  const actions = useCallActions(call.call);
  const engine = useCallEngine();
  const recMine = call.call?.recording?.by === 'me';
  const look: PersonLook = (looks as Record<string, PersonLook>)[p.id] ?? { bg: [p.gradient[0], '#0F0F12'], long: false };

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      {engine.remoteUrl && !call.call?.peerVideoPaused
        ? <RtcVideo url={engine.remoteUrl} style={StyleSheet.absoluteFill} fit={call.call?.screenShare === 'peer' ? 'contain' : 'cover'} />
        : <PersonScene {...look} />}
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4, paddingRight: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: 'rgba(15,15,18,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
          <IconButton icon={ChevronDown} label="Minimise" color="#fff" box={32} size={20} onPress={() => router.back()} />
          <View>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5, maxWidth: 150 }} color="#fff" numberOfLines={1}>{p.name}</AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
              <LiveDot size={6} />
              {call.label ? <AppText variant="caption" color="rgba(255,255,255,0.7)">{call.label}</AppText> : <CallTimer since={call.startedAt} variant="caption" color="rgba(255,255,255,0.7)" />}
            </View>
          </View>
          <View style={{ marginLeft: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.15)' }}>
            <AppText variant="micro" color="#fff" style={{ fontSize: 10 }}>HD</AppText>
          </View>
        </View>
        <View style={{ width: 108, height: 156, borderRadius: 18, overflow: 'hidden', borderWidth: 2, borderColor: 'rgba(255,255,255,0.2)', backgroundColor: colors.surface }}>
          {engine.localUrl && !camOff && !actions.lowData ? (
            <RtcVideo url={engine.localUrl} mirror={!engine.sharing} style={{ flex: 1 }} />
          ) : camOff || actions.lowData ? (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              <VideoOff size={22} color={colors.textSecondary} />
              <AppText variant="caption" color={colors.textSecondary}>{actions.lowData ? 'Low data' : 'Camera off'}</AppText>
            </View>
          ) : (
            <PersonScene {...looks.me} />
          )}
        </View>
      </View>
      <View style={{ marginTop: 10, gap: 8, alignItems: 'center' }}>
        <QualityPill />
        {call.call ? <RecordingBanner call={call.call} /> : null}
        {call.call ? <CallNotices call={call.call} /> : null}
      </View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 20, gap: 10 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 10 }}>
          <Pressable onPress={() => void actions.toggleRecord()} accessibilityRole="button" accessibilityLabel={recMine ? 'Stop recording' : 'Record call (the other person is told)'}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: recMine ? 'rgba(220,38,38,0.9)' : 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <Disc size={15} color="#fff" />
            <AppText variant="caption" color="#fff">{recMine ? 'Stop recording' : 'Record'}</AppText>
          </Pressable>
          <Pressable onPress={() => void actions.toggleLowData()} accessibilityRole="switch" accessibilityState={{ checked: actions.lowData }} accessibilityLabel="Low data, audio-only mode"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: actions.lowData ? '#fff' : 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <Gauge size={15} color={actions.lowData ? '#111' : '#fff'} />
            <AppText variant="caption" color={actions.lowData ? '#111' : '#fff'}>Low data</AppText>
          </Pressable>
        </View>
        <VideoControls
          onEnd={call.end}
          onCameraChange={(off) => { setCamOff(off); callEngine.setCamera(!off); }}
          onMute={(m) => callEngine.setMuted(m)}
          onSwitchCamera={() => callEngine.switchCamera()}
          onShare={() => void actions.toggleShare()}
          sharing={actions.sharing}
        />
      </View>
    </View>
  );
}
