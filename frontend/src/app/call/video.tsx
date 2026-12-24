import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronDown, Disc, Gauge, UserPlus, VideoOff, Volume2 } from 'lucide-react-native';
import { AddCallPeople } from '@/components/AddCallPeople';
import { AppText } from '@/components/AppText';
import { VideoControls } from '@/components/CallControls';
import { CallNotices, QualityPill, RecordingBanner, RtcVideo, useCallActions } from '@/components/CallExtras';
import { CallMoreMenu, CaptionBar, CcBadge, HeldCallStrip, HoldNotice } from '@/components/CallHold';
import { usePip } from '@/lib/pip';
import { DirectCallReactions } from '@/components/CallReactions';
import { CallTimer, LiveDot } from '@/components/Feedback';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { useKeepScreenOn } from '@/lib/rtc/keepScreenOn';
import { IconButton } from '@/components/IconButton';
import { PersonScene, looks, type PersonLook } from '@/components/Illustrations';
import { getPerson } from '@/data/people';
import { useCallSession } from '@/lib/useCallSession';
import { safeId } from '@/lib/validation';
import { fonts } from '@/theme';
import { CallStatusBar, callColors } from '@/lib/callsTheme';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';

/** Minimise: back to whatever was underneath, or the Calls tab after a cold start. */
const leave = () => (router.canGoBack() ? router.back() : router.replace('/calls'));

/** 18 · Active 1-to-1 video call — remote full-bleed, PiP self-view, glass controls. */
export default function VideoCall() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const pid = safeId(id);
  // a bad or missing id closes the screen (no stand-in person)
  useEffect(() => { if (!pid) leave(); }, [pid]);
  return pid ? <VideoCallScreen pid={pid} /> : null;
}

function VideoCallScreen({ pid }: { pid: string }) {
  const colors = callColors();
  const p = getPerson(pid);
  const call = useCallSession(p.id, 'video', 75);
  const insets = useSafeAreaInsets();
  useKeepScreenOn(true);
  const actions = useCallActions(call.call);
  const [adding, setAdding] = useState(false);
  // camera / mic / speaker live in the call engine, so minimising and reopening shows the truth
  const engine = useCallEngine();
  const camOff = engine.cameraOff;
  const { callControls } = useApp();
  /** camera on/off: the track is paused here and the other side is told, so it shows "video paused" instead of a frozen frame */
  const setCamera = (off: boolean) => {
    callEngine.setCamera(!off);
    if (call.call) callControls.setMediaState(!off && !actions.lowData, actions.lowData);
  };
  /** the badge tells the truth: HD only while video is actually flowing at good quality */
  const badge = actions.lowData || !engine.localUrl ? null : engine.reconnecting || engine.quality === 'poor' ? 'SD' : engine.quality === 'good' ? 'HD' : null;
  const recMine = call.call?.recording?.by === 'me';
  const look: PersonLook = (looks as Record<string, PersonLook>)[p.id] ?? { bg: [p.gradient[0], '#0F0F12'], long: false };
  const remoteShown = !!engine.remoteUrl && engine.remoteVideo && !call.call?.peerVideoPaused;
  const inPip = usePip();

  // picture-in-picture window: their video only (and their captions)
  if (inPip) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {remoteShown ? <RtcVideo key={engine.remoteRev} url={engine.remoteUrl ?? ''} style={StyleSheet.absoluteFill} fit="cover" /> : <PersonScene {...look} />}
        <View style={{ position: 'absolute', left: 4, right: 4, bottom: 4 }}><CaptionBar userId={p.id} compact /></View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <CallStatusBar />
      {/* remoteRev re-binds the surface when video starts mid-call (a voice call switched to video) */}
      {remoteShown
        ? <RtcVideo key={engine.remoteRev} url={engine.remoteUrl ?? ''} style={StyleSheet.absoluteFill} fit={call.call?.screenShare === 'peer' ? 'contain' : 'cover'} />
        : <PersonScene {...look} />}
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        {/* shrinks on 360 dp phones (the name truncates) so the self-view keeps its place */}
        <View style={{ flexShrink: 1, minWidth: 0, marginRight: 8, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4, paddingRight: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: 'rgba(15,15,18,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
          <IconButton icon={ChevronDown} label={t('callScreen.minimise')} color="#fff" box={32} size={20} onPress={leave} />
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5, maxWidth: 150 }} color="#fff" numberOfLines={1}>{p.name}</AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
              <LiveDot size={6} />
              {call.label ? <AppText variant="caption" color="rgba(255,255,255,0.7)">{call.label}</AppText> : <CallTimer since={call.startedAt} variant="caption" color="rgba(255,255,255,0.7)" />}
            </View>
          </View>
          {badge ? (
            <View style={{ marginLeft: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.15)' }}>
              <AppText variant="micro" color="#fff" style={{ fontSize: 10 }}>{badge}</AppText>
            </View>
          ) : null}
          <View style={{ marginLeft: 4 }}><CcBadge /></View>
          {/* adding people turns this call into a group call (up to 4) */}
          <IconButton icon={UserPlus} label={t('callScreen.addParticipant')} color="#fff" box={32} size={18} onPress={() => { if (actions.canAddPeople()) setAdding(true); }} />
          <CallMoreMenu call={call.call} />
        </View>
        <View style={{ width: 108, height: 156, flexShrink: 0, borderRadius: 18, overflow: 'hidden', borderWidth: 2, borderColor: 'rgba(255,255,255,0.2)', backgroundColor: colors.surface }}>
          {engine.localUrl && !camOff && !actions.lowData ? (
            <RtcVideo url={engine.localUrl} mirror={!engine.sharing && engine.frontCamera} style={{ flex: 1 }} />
          ) : camOff || actions.lowData ? (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              <VideoOff size={22} color={colors.textSecondary} />
              <AppText variant="caption" color={colors.textSecondary}>{actions.lowData ? t('callScreen.lowData') : t('callScreen.cameraOff')}</AppText>
            </View>
          ) : (
            <PersonScene {...looks.me} />
          )}
        </View>
      </View>
      <View style={{ marginTop: 10, gap: 8, alignItems: 'center' }}>
        <QualityPill />
        <HeldCallStrip />
        {call.call ? <RecordingBanner call={call.call} /> : null}
        {call.call ? <CallNotices call={call.call} /> : null}
      </View>
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <HoldNotice call={call.call} />
      </View>
      <View style={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 20, gap: 10 }}>
        <CaptionBar userId={p.id} />
        <DirectCallReactions callId={call.call?.callId} connected={call.phase === 'connected'} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 }}>
          <Pressable onPress={() => void actions.toggleRecord()} accessibilityRole="button" accessibilityLabel={recMine ? t('callScreen.stopRecording') : t('callScreen.recordA11y')}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: recMine ? 'rgba(220,38,38,0.9)' : 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <Disc size={15} color="#fff" />
            <AppText variant="caption" color="#fff">{recMine ? t('callScreen.stopRecording') : t('callScreen.record')}</AppText>
          </Pressable>
          <Pressable onPress={() => void actions.toggleLowData()} accessibilityRole="switch" accessibilityState={{ checked: actions.lowData }} accessibilityLabel={t('callScreen.lowDataA11y')}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: actions.lowData ? '#fff' : 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <Gauge size={15} color={actions.lowData ? '#111' : '#fff'} />
            <AppText variant="caption" color={actions.lowData ? '#111' : '#fff'}>{t('callScreen.lowData')}</AppText>
          </Pressable>
          <Pressable onPress={() => callEngine.setSpeaker(!engine.speaker)} accessibilityRole="switch" accessibilityState={{ checked: engine.speaker }} accessibilityLabel={t('callScreen.speaker')}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: engine.speaker ? '#fff' : 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <Volume2 size={15} color={engine.speaker ? '#111' : '#fff'} />
            <AppText variant="caption" color={engine.speaker ? '#111' : '#fff'}>{t('callScreen.speaker')}</AppText>
          </Pressable>
        </View>
        <VideoControls
          onEnd={call.end}
          onCameraChange={setCamera}
          onMute={(m) => callEngine.setMuted(m)}
          onSwitchCamera={() => callEngine.switchCamera()}
          muted={engine.muted}
          camOff={engine.cameraOff}
          front={engine.frontCamera}
          onShare={() => void actions.toggleShare()}
          sharing={actions.sharing}
        />
      </View>
      <AddCallPeople visible={adding} peerId={p.id} onClose={() => setAdding(false)} />
    </View>
  );
}
