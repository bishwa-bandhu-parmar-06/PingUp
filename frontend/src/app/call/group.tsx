import React, { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, Share, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import {
  ChevronDown, Gauge, Link as LinkIcon, Lock, Mic, MicOff, Pause, Phone, PhoneOff, Repeat, Smile, SwitchCamera, UserPlus, Video, VideoOff, Volume2, type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { withSystemUi } from '@/lib/appLock';
import { Avatar } from '@/components/Avatar';
import { RtcVideo } from '@/components/CallExtras';
import { CallMoreMenu, CaptionBar, CcBadge } from '@/components/CallHold';
import { DemoGroupCall } from '@/components/DemoGroupCall';
import { CallReactionBar, FloatingReactions, HandBadge } from '@/components/CallReactions';
import { CallTimer, PulseRing } from '@/components/Feedback';
import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/Motion';
import { firstName, getPerson } from '@/data/people';
import { callInviteText } from '@/lib/callLinks';
import { groupCallName } from '@/lib/callsUi';
import { groupCall, MAX_CALL_PEOPLE, useGroupCall, type GroupRoom, groupIsVideo, sharerOf } from '@/lib/groupCall';
import { roomLeft } from '@/lib/rtc/groupCallCore';
import { gridCells, groupControls, once, tileStatus, type GroupControl } from '@/lib/groupCallScreenCore';
import type { FloatingReaction } from '@/lib/callReactions';
import { isHeld } from '@/lib/groupHoldCore';
import { callScreen } from '@/lib/useCallSession';
import { nativeNotify } from '@/lib/nativeNotify';
import { ShareSheet, ShareStage, useGroupShare } from '@/components/ShareScreen';
import { ConfirmDialog } from '@/components/Sheets';
import { usePip } from '@/lib/pip';
import { useKeepScreenOn } from '@/lib/rtc/keepScreenOn';
import { nav } from '@/lib/nav';
import { consumePendingAnswer, onCallCleared, onIncomingCall } from '@/lib/notifier';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { fonts } from '@/theme';
import { CallStatusBar, callColors } from '@/lib/callsTheme';

const leave = () => (router.canGoBack() ? router.back() : router.replace('/calls'));
/** opened with no call to show: close after this (connected) or this (still connecting, e.g. from a notification) */
const NO_CALL_READY_MS = 3_000;
const NO_CALL_MS = 15_000;

function RoundBtn({ icon: Icon, label, on, danger, onPress, size = 56 }: { icon: LucideIcon; label: string; on?: boolean; danger?: boolean; onPress: () => void; size?: number }) {
  const colors = callColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={on === undefined ? undefined : { selected: on }}
      style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1, backgroundColor: danger ? colors.danger : on ? colors.text : 'rgba(255,255,255,0.12)' })}
    >
      <Icon size={size * 0.42} color={danger ? colors.white : on ? '#111' : colors.text} />
    </Pressable>
  );
}

interface TileProps {
  id: string; self: boolean; url: string | null; videoKey: number; videoOn: boolean; mirror: boolean; fit: 'cover' | 'contain';
  status: 'ringing' | 'connecting' | 'reconnecting' | null; speaking: boolean; muted: boolean; hand: number; reactions: FloatingReaction[]; onHold: boolean;
}
const sameTile = (a: TileProps, b: TileProps) => (Object.keys(a) as (keyof TileProps)[]).every((k) => k === 'reactions'
  ? a.reactions.length === b.reactions.length && a.reactions.every((r, i) => r.key === b.reactions[i]!.key)
  : a[k] === b[k]);

/** Someone's tile: their video, or their photo while the camera is off / voice call / still ringing. */
function Tile({ id, room, self = false, photo }: { id: string; room: GroupRoom; self?: boolean; /** their picture: the video is a shared screen, shown elsewhere */ photo?: boolean }) {
  const who = self ? groupCall.myId : id;
  // Low data: my camera isn't sent, so my tile shows my photo like everyone else sees
  const pm = self ? { muted: room.muted, video: room.video && !room.lowData } : room.peerMedia[id];
  const url = (self ? room.localUrl : room.streams[id]) ?? null;
  return (
    <TileView
      id={id} self={self} url={url} videoKey={self ? 0 : room.videoRev[id] ?? 0}
      videoOn={!photo && (pm?.video ?? room.media === 'video')} mirror={self && room.frontCamera}
      fit={!self && room.peerMedia[id]?.screen ? 'contain' : 'cover'}
      status={tileStatus({ self, ringing: room.ringing.includes(id), joined: room.joined.includes(id), hasStream: !!url, sendsNothing: !!pm?.muted && pm.video === false, link: room.away?.includes(id) ? 'disconnected' : room.peerState?.[id] })}
      speaking={room.speaking === who}
      muted={!!pm?.muted} hand={room.hands.indexOf(who)} reactions={room.reactions.filter((r) => r.userId === who)}
      // taking a 1-to-1 call: still in the room, without sound or video
      onHold={isHeld(room.onHold, who)}
    />
  );
}

const SPEAKING = '#22C55E';
/** a small tile in the row under an enlarged one */
const STRIP_W = 88;
const STRIP_H = 118;
const statusText = (s: TileProps['status']) => (s === 'ringing' ? t('callScreen.ringing') : s === 'reconnecting' ? t('callScreen.reconnecting') : t('calls.connecting'));

/** Memoised: a reaction or a hand elsewhere doesn't redraw every video (budget phones). */
const TileView = React.memo(function TileView({ id, self, url, videoKey, videoOn, mirror, fit, status, speaking, muted, hand, reactions, onHold }: TileProps) {
  const colors = callColors();
  return (
    <View style={{ flex: 1, borderRadius: 18, overflow: 'hidden', backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: speaking ? SPEAKING : 'transparent' }}>
      {videoOn && url ? <RtcVideo key={videoKey} url={url} mirror={mirror} style={StyleSheet.absoluteFill} fit={fit} /> : (
        <View style={{ alignItems: 'center', gap: 8, opacity: status === 'ringing' ? 0.55 : 1 }}>
          <Avatar id={self ? 'me' : id} size={72} />
          {status ? <AppText variant="caption" color={colors.textSecondary}>{statusText(status)}</AppText> : null}
        </View>
      )}
      <View style={{ position: 'absolute', left: 8, bottom: 8, maxWidth: '68%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)' }}>
        {muted ? <MicOff size={12} color={colors.danger} /> : null}
        <AppText style={{ fontFamily: fonts.medium, fontSize: 12, flexShrink: 1 }} color="#fff" numberOfLines={1}>{self ? t('common.you') : firstName(id)}</AppText>
      </View>
      {hand >= 0 ? <HandBadge position={hand + 1} /> : null}
      {status === 'reconnecting' && videoOn && url ? (
        <View style={{ position: 'absolute', top: 8, alignSelf: 'center', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.75)' }}>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 12 }} color="#fff">{t('callScreen.reconnecting')}</AppText>
        </View>
      ) : null}
      {onHold ? (
        <View style={{ position: 'absolute', top: 8, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.75)' }}>
          <Pause size={12} color="#FDE68A" />
          <AppText style={{ fontFamily: fonts.medium, fontSize: 12 }} color="#fff">{t('callExtras.onHoldTile')}</AppText>
        </View>
      ) : null}
      <FloatingReactions items={reactions} />
      {self ? null : <View style={{ position: 'absolute', left: 6, right: 6, bottom: 38 }}><CaptionBar userId={id} compact /></View>}
    </View>
  );
}, sameTile);

/** Ringing: "Vaanio group video call" with everyone who's in it, Decline / Accept. */
function Incoming({ close }: { close: () => void }) {
  const colors = callColors();
  const { incoming } = useGroupCall();
  const insets = useSafeAreaInsets();
  const roomId = incoming?.roomId;
  // one answer at a time: a second tap (or the notification's Answer meanwhile) must not answer again
  const [accepting, setAccepting] = useState(false);
  const busy = useRef(false);
  const accept = () => {
    if (busy.current) return;
    busy.current = true;
    setAccepting(true);
    void groupCall.accept().then((ok) => { if (!ok) close(); }).finally(() => { busy.current = false; setAccepting(false); });
  };
  const acceptRef = useRef(accept);
  useEffect(() => { acceptRef.current = accept; });
  // ring like a 1-to-1 call: the ringtone in the open app, the full-screen call notification in the
  // background ("Answer" there opens Vaanio and answers here); stops when this screen goes
  useEffect(() => {
    if (!incoming) return;
    // Decline on that notification declines on the server too (the room's decline token), like in here
    onIncomingCall({
      callId: incoming.roomId, chatId: incoming.chatId ?? '', media: incoming.media, callerId: incoming.from,
      name: groupCallName(incoming.participants), caller: getPerson(incoming.from).name, group: true, token: incoming.dt,
    });
    const buzz = nativeNotify.available ? undefined : setInterval(() => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {}), 1600);
    const answerIfAsked = () => { if (consumePendingAnswer(incoming.roomId)) acceptRef.current(); };
    answerIfAsked();
    // Vaanio was in the background: the notification's Answer brings it back
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') setTimeout(answerIfAsked, 0); });
    // Answer tapped while Vaanio was already in front (lock screen over it)
    const action = nativeNotify.onCallAction(() => setTimeout(answerIfAsked, 0));
    return () => { clearInterval(buzz); sub.remove(); action.remove(); onCallCleared(incoming.roomId); };
  }, [roomId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!incoming) return null;
  const others = incoming.participants;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 32, alignItems: 'center' }}>
      <CallStatusBar />
      <LinearGradient colors={['rgba(139,30,63,0.55)', 'rgba(139,30,63,0)']} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 0.6 }} style={StyleSheet.absoluteFill} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Lock size={13} color={colors.textSecondary} />
        <AppText variant="caption" color={colors.textSecondary}>{t(incoming.media === 'video' ? 'callScreen.groupIncomingVideo' : 'callScreen.groupIncomingVoice')}</AppText>
      </View>
      <View style={{ marginTop: 56, width: 150, height: 150, alignItems: 'center', justifyContent: 'center' }}>
        <PulseRing size={150} />
        <View style={{ flexDirection: 'row' }}>
          {others.slice(0, 3).map((id, i) => (
            <View key={id} style={{ marginLeft: i ? -26 : 0, borderRadius: 50, borderWidth: 3, borderColor: colors.bg }}>
              <Avatar id={id} size={others.length > 1 ? 76 : 132} />
            </View>
          ))}
        </View>
      </View>
      <AppText color={colors.text} variant="h1" style={{ fontSize: 24, marginTop: 32, paddingHorizontal: 24, textAlign: 'center' }} numberOfLines={2}>{groupCallName(others)}</AppText>
      <AppText color={colors.textSecondary} style={{ marginTop: 8 }}>{t('callScreen.isCalling', { name: getPerson(incoming.from).name })}</AppText>
      <View style={{ flex: 1 }} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-around', alignSelf: 'stretch', paddingHorizontal: 32 }}>
        <View style={{ alignItems: 'center', gap: 10 }}>
          <RoundBtn icon={PhoneOff} label={t('callScreen.decline')} danger size={68} onPress={() => { if (busy.current) return; void groupCall.decline(); close(); }} />
          <AppText variant="caption" color={colors.textSecondary}>{t('callScreen.decline')}</AppText>
        </View>
        <View style={{ alignItems: 'center', gap: 10 }}>
          <PressableScale
            onPress={accept}
            disabled={accepting}
            accessibilityLabel={t('callScreen.accept')}
            accessibilityState={{ busy: accepting, disabled: accepting }}
            style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center', opacity: accepting ? 0.6 : 1 }}
          >
            {incoming.media === 'video' ? <Video size={28} color={colors.white} /> : <Phone size={28} color={colors.white} />}
          </PressableScale>
          <AppText variant="caption" color={colors.textSecondary}>{accepting ? t('calls.connecting') : t('callScreen.accept')}</AppText>
        </View>
      </View>
    </View>
  );
}

/** Live group call (mesh, up to 4 people) — also call-link calls. */
export default function GroupCall() {
  const colors = callColors();
  const { state, callControls } = useApp();
  const { room, incoming, ready } = useGroupCall();
  const insets = useSafeAreaInsets();
  const [hadRoom, setHadRoom] = useState(false);
  const [reacting, setReacting] = useState(false);
  /** the person tapped to fill the screen (WhatsApp-style); null: everyone in the grid */
  const [focus, setFocus] = useState<string | null>(null);
  /** long-pressed someone to mute them (asks first) */
  const [muting, setMuting] = useState<string | null>(null);
  const [gridWidth, setGridWidth] = useState(0);
  const inPip = usePip();
  const share = useGroupShare(room);
  const sharer = room ? sharerOf(room) : null;
  // this screen goes back once: hang up + the auto-close below must not also pop the chat under it
  const [closer] = useState(() => once(leave));
  const close = closer.run;
  useKeepScreenOn(!!room && groupIsVideo(room) && !room.waiting);

  // the call ended (or the ringing stopped) while this screen is open → close it
  const active = !!room || !!incoming;
  if (active && !hadRoom) setHadRoom(true);
  useEffect(() => {
    // a 1-to-1 call on hold takes over instead (GroupCallHost)
    if (!state.live || active || state.heldCall) return;
    // never had a call (the ringing ended before it opened): give a cold start's connection a moment, then close
    const timer = setTimeout(close, hadRoom ? 0 : ready ? NO_CALL_READY_MS : NO_CALL_MS);
    return () => clearTimeout(timer);
  }, [state.live, hadRoom, active, ready, !!state.heldCall]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!state.live) return <DemoGroupCall />;
  if (!room) return incoming ? <Incoming close={close} /> : <View style={{ flex: 1, backgroundColor: colors.bg }} />;

  if (room.waiting) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 80, paddingBottom: insets.bottom + 32, alignItems: 'center', paddingHorizontal: 32 }}>
        <CallStatusBar />
        <View style={{ width: 120, height: 120, alignItems: 'center', justifyContent: 'center' }}>
          <PulseRing size={120} />
          <Avatar id={room.hostId} size={100} />
        </View>
        <AppText color={colors.text} variant="h1" style={{ fontSize: 22, marginTop: 32, textAlign: 'center' }}>{t('callScreen.asking')}</AppText>
        <AppText color={colors.textSecondary} style={{ marginTop: 8, textAlign: 'center' }}>{t('callScreen.letYouIn', { name: getPerson(room.hostId).name })}</AppText>
        <View style={{ flex: 1 }} />
        <RoundBtn icon={PhoneOff} label={t('common.cancel')} danger size={64} onPress={() => { void groupCall.leave(); close(); }} />
        <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 10 }}>{t('common.cancel')}</AppText>
      </View>
    );
  }

  const others = room.joined.filter((id) => id !== groupCall.myId);
  const tiles = [...others, ...room.ringing.filter((id) => !others.includes(id))];
  const all = [{ id: groupCall.myId, self: true }, ...tiles.map((id) => ({ id, self: false }))];
  const cells = gridCells(all.length);
  const isHost = room.hostId === groupCall.myId;
  // people knocking take a place too (the server counts them)
  const full = roomLeft(room, MAX_CALL_PEOPLE) === 0;
  const status = room.startedAt ? null : room.ringing.length ? t('callScreen.ringing') : room.linkCode ? t('callScreen.waitingOthers') : t('callScreen.calling');

  // picture-in-picture window: one person's video (the first with video arriving), no controls
  if (inPip) {
    const shown = sharer ?? others.find((id) => room.streams[id] && (room.peerMedia[id]?.video ?? room.media === 'video')) ?? others[0];
    return (
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {shown ? <Tile id={shown} room={room} /> : <Tile id={groupCall.myId} room={room} self />}
      </View>
    );
  }

  const shareLink = () => {
    if (!room.linkCode) return;
    const message = callInviteText(room.media, room.linkCode);
    void withSystemUi(() => Share.share({ message })).catch(() => {});
  };

  const header = (
    <>
      <View style={{ height: 58, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 4 }}>
        <IconButton color={colors.text} icon={ChevronDown} label={t('callScreen.minimise')} onPress={close} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText color={colors.text} style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{tiles.length ? groupCallName(others, room.ringing) : room.linkCode ? t('callScreen.callLink') : t('callScreen.call')}</AppText>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Lock size={11} color={colors.textSecondary} />
            {status ? <AppText variant="caption" color={colors.textSecondary}>{status}</AppText> : <CallTimer since={room.startedAt!} variant="caption" color={colors.textSecondary} />}
          </View>
        </View>
        <CcBadge />
        {room.linkCode ? <IconButton color={colors.text} icon={LinkIcon} label={t('callScreen.shareCallLink')} onPress={shareLink} /> : null}
        {/* at 4 people there's no room: the Add button goes away until someone leaves */}
        {full ? null : <IconButton color={colors.text} icon={UserPlus} label={t('callScreen.addParticipant')} onPress={() => nav.push({ pathname: '/new-call', params: { add: '1' } })} />}
        <CallMoreMenu onShare={share.toggle} sharing={room.sharing} />
      </View>
    </>
  );
  const notices = (
    <>
      {isHeld(room.onHold, groupCall.myId) ? (
        <View accessibilityLiveRegion="polite" style={{ marginHorizontal: 12, marginBottom: 8, padding: 12, borderRadius: 16, backgroundColor: colors.raised, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Pause size={18} color="#FDE68A" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText color={colors.text} style={{ fontFamily: fonts.semibold }}>{t('callExtras.youHeldGroup')}</AppText>
            <AppText variant="caption" color={colors.textSecondary}>{t('callExtras.heldGroupInfo')}</AppText>
          </View>
          <Pressable onPress={() => void callControls.returnToGroup()} accessibilityRole="button" accessibilityLabel={t('callExtras.returnToGroupA11y')} style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.accent }}>
            <AppText style={{ fontFamily: fonts.semibold }} color={colors.white}>{t('callExtras.returnToGroup')}</AppText>
          </Pressable>
        </View>
      ) : null}
      {state.heldCall ? (
        <View style={{ marginHorizontal: 12, marginBottom: 8, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16, backgroundColor: colors.raised, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Pause size={16} color="#FDE68A" />
          <AppText color={colors.text} style={{ flex: 1 }} numberOfLines={1}>{t('callExtras.nameOnHold', { name: getPerson(state.heldCall.personId).name })}</AppText>
          <Pressable
            onPress={() => { const h = state.heldCall; if (h) void callControls.swap().then((ok) => { if (ok) router.replace(callScreen(h)); }); }}
            accessibilityRole="button" accessibilityLabel={t('callExtras.swapTo', { name: getPerson(state.heldCall.personId).name })}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: '#2563EB' }}
          >
            <Repeat size={14} color="#fff" />
            <AppText style={{ fontFamily: fonts.semibold }} color="#fff">{t('callExtras.swap')}</AppText>
          </Pressable>
        </View>
      ) : null}
      {isHost && room.knocking.length ? (
        <View style={{ marginHorizontal: 12, marginBottom: 8, padding: 12, borderRadius: 16, backgroundColor: colors.raised, gap: 10 }}>
          {room.knocking.map((id) => (
            <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Avatar id={id} size={36} />
              <AppText color={colors.text} style={{ flex: 1 }} numberOfLines={1}><AppText color={colors.text} style={{ fontFamily: fonts.semibold }}>{getPerson(id).name}</AppText> {t('callScreen.wantsToJoin')}</AppText>
              <Pressable onPress={() => void groupCall.admit(id, false)} accessibilityRole="button" style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
                <AppText style={{ fontFamily: fonts.semibold }} color={colors.textSecondary}>{t('callScreen.deny')}</AppText>
              </Pressable>
              <Pressable onPress={() => void groupCall.admit(id, true)} accessibilityRole="button" style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.accent }}>
                <AppText style={{ fontFamily: fonts.semibold }} color={colors.white}>{t('callScreen.letIn')}</AppText>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
  // the speaker stays in video calls too; the camera rests while the screen is shared
  const bar = groupControls({ video: room.video, sharing: room.sharing });
  const camOn = room.video && !room.lowData;
  const button = (k: GroupControl) => {
    const size = bar.size;
    switch (k) {
      case 'switchCamera': return <RoundBtn key={k} size={size} icon={SwitchCamera} label={t('callScreen.switchCamera')} onPress={() => groupCall.switchCamera()} />;
      case 'speaker': return <RoundBtn key={k} size={size} icon={Volume2} label={t('callScreen.speaker')} on={room.speaker} onPress={() => groupCall.setSpeaker(!room.speaker)} />;
      // on Low data the camera is off for everyone: turning it on ends Low data
      case 'camera': return <RoundBtn key={k} size={size} icon={camOn ? Video : VideoOff} label={camOn ? t('callScreen.camOff') : t('callScreen.camOn')} on={!camOn} onPress={() => { if (room.lowData) { groupCall.setLowData(false); if (!room.video) groupCall.setVideo(true); } else groupCall.setVideo(!room.video); }} />;
      case 'mic': return <RoundBtn key={k} size={size} icon={room.muted ? MicOff : Mic} label={room.muted ? t('common.unmute') : t('common.mute')} on={room.muted} onPress={() => groupCall.setMuted(!room.muted)} />;
      case 'react': return <RoundBtn key={k} size={size} icon={Smile} label={reacting ? t('callScreen.hideReactions') : t('callScreen.reactionsHand')} on={reacting || room.hands.includes(groupCall.myId)} onPress={() => setReacting((v) => !v)} />;
      case 'end': return <RoundBtn key={k} size={size} icon={PhoneOff} label={t('callScreen.endCall')} danger onPress={() => { void groupCall.leave(); close(); }} />;
    }
  };
  const controls = (
    <>
      {groupIsVideo(room) || room.media === 'video' || room.lowData ? (
        <View style={{ alignItems: 'center', marginTop: 8 }}>
          <Pressable onPress={() => groupCall.setLowData(!room.lowData)} accessibilityRole="switch" accessibilityState={{ checked: room.lowData }} accessibilityLabel={t('callScreen.lowDataA11y')}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: room.lowData ? '#fff' : 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
            <Gauge size={15} color={room.lowData ? '#111' : '#fff'} />
            <AppText variant="caption" color={room.lowData ? '#111' : '#fff'}>{t('callScreen.lowData')}</AppText>
          </Pressable>
        </View>
      ) : null}
      {reacting ? (
        <View style={{ marginTop: 10 }}>
          <CallReactionBar
            onReact={(e) => void groupCall.react(e)}
            hand={room.hands.includes(groupCall.myId)}
            onHand={() => void groupCall.raiseHand(!room.hands.includes(groupCall.myId))}
          />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', marginHorizontal: 12, marginTop: 10, marginBottom: insets.bottom + 16, paddingVertical: 12, borderRadius: 30, backgroundColor: 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
        {bar.keys.map((k) => button(k))}
      </View>
    </>
  );
  const shareSheet = <ShareSheet visible={share.asking} onClose={share.close} onStart={(audio) => void share.start(audio)} />;

  const nameOf = (x: { id: string; self: boolean }) => (x.self ? t('common.you') : firstName(x.id));
  // long press someone in the call who can be heard: mute them for everyone (WhatsApp-style)
  const canMute = (x: { id: string; self: boolean }) => !x.self && room.joined.includes(x.id) && !room.peerMedia[x.id]?.muted;
  const askMute = (x: { id: string; self: boolean }) => { if (canMute(x)) { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); setMuting(x.id); } };
  const muteDialog = (
    <ConfirmDialog
      visible={!!muting} destructive={false}
      title={muting ? t('callScreen.mutePeerQ', { name: firstName(muting) }) : ''}
      message={muting ? t('callScreen.mutePeerInfo', { name: firstName(muting) }) : undefined}
      confirmLabel={t('common.mute')}
      onConfirm={() => { const id = muting; setMuting(null); if (id) void groupCall.mutePeer(id); }}
      onCancel={() => setMuting(null)}
    />
  );

  // someone shares: the screen gets the room, everyone moves to the bottom
  if (room.sharing || sharer) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top }}>
        <CallStatusBar />
        <ShareStage
          mine={room.sharing} url={sharer ? room.streams[sharer] : null} rev={sharer ? room.videoRev[sharer] ?? 0 : 0} audio={room.sharingAudio}
          onStop={share.toggle}
          header={<>{header}{sharer ? <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', paddingBottom: 6 }}>{t('callScreen.sharingScreen', { name: firstName(sharer) })}</AppText> : null}</>}
          notice={notices}
          people={all.map((x) => (
            <Pressable key={x.id || 'me'} style={{ width: 82, height: 110 }} disabled={!canMute(x)} onLongPress={() => askMute(x)} delayLongPress={450}
              accessibilityRole="button" accessibilityLabel={canMute(x) ? t('callScreen.mutePeer', { name: nameOf(x) }) : nameOf(x)}>
              <Tile id={x.id} room={room} self={x.self} photo={x.self ? room.sharing : x.id === sharer} />
            </Pressable>
          ))}
          controls={controls}
        />
        {muteDialog}
      </View>
    );
  }

  // tap a tile: that person fills the screen, the others wait in a row below; tap again for everyone
  const big = all.length > 1 ? all.find((x) => x.id === focus) ?? null : null;
  // enlarged: that tile takes the space above a row of the others (beside it, not over it: Android draws
  // video surfaces in any order); same parent either way, so no video is re-mounted
  const small = big ? all.filter((x) => x !== big) : [];
  const tileBox = (x: { id: string; self: boolean }, i: number): object => {
    if (!big) return { width: cells[i]?.width ?? '50%', height: cells[i]?.height ?? '50%', padding: 4 };
    if (x === big) return { position: 'absolute', left: 4, right: 4, top: 0, bottom: STRIP_H + 8, padding: 4 };
    const j = small.indexOf(x);
    return { position: 'absolute', bottom: 4, width: STRIP_W, height: STRIP_H, padding: 4, left: Math.max(4, (gridWidth - small.length * STRIP_W) / 2) + j * STRIP_W };
  };
  const tapTile = (x: { id: string; self: boolean }, children: React.ReactNode) => (
    <Pressable
      style={{ flex: 1 }} disabled={all.length < 2}
      onPress={() => setFocus(big?.id === x.id ? null : x.id)}
      onLongPress={() => askMute(x)} delayLongPress={450}
      accessibilityRole="button" accessibilityLabel={big?.id === x.id ? t('callScreen.showEveryone') : t('callScreen.enlargeTile', { name: nameOf(x) })}
      accessibilityActions={canMute(x) ? [{ name: 'mute', label: t('callScreen.mutePeer', { name: nameOf(x) }) }] : undefined}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'mute') askMute(x); }}
    >
      {children}
    </Pressable>
  );
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
      <CallStatusBar />
      {header}
      {notices}
      {/* one flat grid keyed by person: someone joining, leaving or being enlarged never re-mounts the other videos */}
      <View onLayout={(e) => setGridWidth(e.nativeEvent.layout.width)} style={{ flex: 1, paddingHorizontal: 4, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'stretch' }}>
        {all.map((x, i) => (
          <View key={x.id || 'me'} style={tileBox(x, i)}>
            {tapTile(x, <Tile id={x.id} room={room} self={x.self} />)}
            {/* the same as a long press, where people can see it (a small tile has no room for it) */}
            {canMute(x) && (!big || x === big) ? (
              <Pressable onPress={() => askMute(x)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('callScreen.mutePeer', { name: nameOf(x) })}
                style={({ pressed }) => ({ position: 'absolute', right: 12, bottom: 12, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? 'rgba(15,15,18,0.9)' : 'rgba(15,15,18,0.6)' })}>
                <Mic size={18} color="#fff" />
              </Pressable>
            ) : null}
          </View>
        ))}
      </View>

      {controls}
      {shareSheet}
      {muteDialog}
    </View>
  );
}
