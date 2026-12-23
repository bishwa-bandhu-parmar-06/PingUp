import React, { useEffect, useState } from 'react';
import { AppState, Pressable, Share, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import {
  ChevronDown, Link as LinkIcon, Lock, Mic, MicOff, Phone, PhoneOff, SwitchCamera, UserPlus, Video, VideoOff, Volume2, type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { RtcVideo } from '@/components/CallExtras';
import { DemoGroupCall } from '@/components/DemoGroupCall';
import { CallTimer, PulseRing } from '@/components/Feedback';
import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/Motion';
import { firstName, getPerson } from '@/data/people';
import { callInviteText } from '@/lib/callLinks';
import { groupCallName } from '@/lib/callsUi';
import { groupCall, MAX_CALL_PEOPLE, useGroupCall, type GroupRoom } from '@/lib/groupCall';
import { nativeNotify } from '@/lib/nativeNotify';
import { nav } from '@/lib/nav';
import { consumePendingAnswer, onCallCleared, onIncomingCall } from '@/lib/notifier';
import { useApp } from '@/store/AppStore';
import { fonts } from '@/theme';
import { CallStatusBar, callColors } from '@/lib/callsTheme';

const leave = () => (router.canGoBack() ? router.back() : router.replace('/calls'));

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

/** Someone's tile: their video, or their photo while the camera is off / voice call / still ringing. */
function Tile({ id, room, self }: { id: string; room: GroupRoom; self?: boolean }) {
  const colors = callColors();
  const ringing = room.ringing.includes(id);
  const pm = self ? { muted: room.muted, video: room.video } : room.peerMedia[id];
  const videoOn = room.media === 'video' && (pm?.video ?? true);
  const url = self ? room.localUrl : room.streams[id];
  return (
    <View style={{ flex: 1, borderRadius: 18, overflow: 'hidden', backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
      {videoOn && url ? <RtcVideo url={url} mirror={self} style={StyleSheet.absoluteFill} /> : (
        <View style={{ alignItems: 'center', gap: 8, opacity: ringing ? 0.55 : 1 }}>
          <Avatar id={self ? 'me' : id} size={72} />
          {ringing ? <AppText variant="caption" color={colors.textSecondary}>Ringing…</AppText> : null}
        </View>
      )}
      <View style={{ position: 'absolute', left: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)' }}>
        {pm?.muted ? <MicOff size={12} color={colors.danger} /> : null}
        <AppText style={{ fontFamily: fonts.medium, fontSize: 12 }} color="#fff" numberOfLines={1}>{self ? 'You' : firstName(id)}</AppText>
      </View>
    </View>
  );
}

/** Ringing: "PingUp group video call" with everyone who's in it, Decline / Accept. */
function Incoming() {
  const colors = callColors();
  const { incoming } = useGroupCall();
  const insets = useSafeAreaInsets();
  const roomId = incoming?.roomId;
  // ring like a 1-to-1 call: the ringtone in the open app, the full-screen call notification in the
  // background ("Answer" there opens PingUp and answers here); stops when this screen goes
  useEffect(() => {
    if (!incoming) return;
    // Decline on that notification declines on the server too (the room's decline token), like in here
    onIncomingCall({
      callId: incoming.roomId, chatId: incoming.chatId ?? '', media: incoming.media, callerId: incoming.from,
      name: groupCallName(incoming.participants), caller: getPerson(incoming.from).name, group: true, token: incoming.dt,
    });
    const buzz = nativeNotify.available ? undefined : setInterval(() => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {}), 1600);
    const answerIfAsked = () => { if (consumePendingAnswer(incoming.roomId)) void groupCall.accept().then((ok) => { if (!ok) leave(); }); };
    answerIfAsked();
    // PingUp was in the background: the notification's Answer brings it back
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') setTimeout(answerIfAsked, 0); });
    return () => { clearInterval(buzz); sub.remove(); onCallCleared(incoming.roomId); };
  }, [roomId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!incoming) return null;
  const others = incoming.participants;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 32, alignItems: 'center' }}>
      <CallStatusBar />
      <LinearGradient colors={['rgba(139,30,63,0.55)', 'rgba(139,30,63,0)']} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 0.6 }} style={StyleSheet.absoluteFill} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Lock size={13} color={colors.textSecondary} />
        <AppText variant="caption" color={colors.textSecondary}>PingUp group {incoming.media} call</AppText>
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
      <AppText color={colors.textSecondary} style={{ marginTop: 8 }}>{getPerson(incoming.from).name} is calling…</AppText>
      <View style={{ flex: 1 }} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-around', alignSelf: 'stretch', paddingHorizontal: 32 }}>
        <View style={{ alignItems: 'center', gap: 10 }}>
          <RoundBtn icon={PhoneOff} label="Decline" danger size={68} onPress={() => { void groupCall.decline(); leave(); }} />
          <AppText variant="caption" color={colors.textSecondary}>Decline</AppText>
        </View>
        <View style={{ alignItems: 'center', gap: 10 }}>
          <PressableScale
            onPress={() => void groupCall.accept().then((ok) => { if (!ok) leave(); })}
            accessibilityLabel="Accept"
            style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' }}
          >
            {incoming.media === 'video' ? <Video size={28} color={colors.white} /> : <Phone size={28} color={colors.white} />}
          </PressableScale>
          <AppText variant="caption" color={colors.textSecondary}>Accept</AppText>
        </View>
      </View>
    </View>
  );
}

/** Live group call (mesh, up to 4 people) — also call-link calls. */
export default function GroupCall() {
  const colors = callColors();
  const { state, toast } = useApp();
  const { room, incoming } = useGroupCall();
  const insets = useSafeAreaInsets();
  const [hadRoom, setHadRoom] = useState(false);

  // the call ended (or the ringing stopped) while this screen is open → close it
  const active = !!room || !!incoming;
  if (active && !hadRoom) setHadRoom(true);
  useEffect(() => {
    if (state.live && hadRoom && !active) leave();
  }, [state.live, hadRoom, active]);

  if (!state.live) return <DemoGroupCall />;
  if (!room) return incoming ? <Incoming /> : <View style={{ flex: 1, backgroundColor: colors.bg }} />;

  if (room.waiting) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 80, paddingBottom: insets.bottom + 32, alignItems: 'center', paddingHorizontal: 32 }}>
        <CallStatusBar />
        <View style={{ width: 120, height: 120, alignItems: 'center', justifyContent: 'center' }}>
          <PulseRing size={120} />
          <Avatar id={room.hostId} size={100} />
        </View>
        <AppText color={colors.text} variant="h1" style={{ fontSize: 22, marginTop: 32, textAlign: 'center' }}>Asking to join…</AppText>
        <AppText color={colors.textSecondary} style={{ marginTop: 8, textAlign: 'center' }}>{getPerson(room.hostId).name} will let you in soon.</AppText>
        <View style={{ flex: 1 }} />
        <RoundBtn icon={PhoneOff} label="Cancel" danger size={64} onPress={() => { void groupCall.leave(); leave(); }} />
        <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 10 }}>Cancel</AppText>
      </View>
    );
  }

  const others = room.joined.filter((id) => id !== groupCall.myId);
  const tiles = [...others, ...room.ringing.filter((id) => !others.includes(id))];
  const all = [{ id: groupCall.myId, self: true }, ...tiles.map((id) => ({ id, self: false }))];
  const rows = all.length <= 2 ? all.map((t) => [t]) : [all.slice(0, 2), all.slice(2, 4)];
  const isHost = room.hostId === groupCall.myId;
  const full = room.joined.length + room.ringing.length >= MAX_CALL_PEOPLE;
  const status = room.startedAt ? null : room.ringing.length ? 'Ringing…' : room.linkCode ? 'Waiting for others to join' : 'Calling…';

  const shareLink = () => {
    if (!room.linkCode) return;
    void Share.share({ message: callInviteText(room.media, room.linkCode) }).catch(() => {});
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
      <CallStatusBar />
      <View style={{ height: 58, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 4 }}>
        <IconButton color={colors.text} icon={ChevronDown} label="Minimise" onPress={leave} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText color={colors.text} style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{tiles.length ? groupCallName(others, room.ringing) : room.linkCode ? 'Call link' : 'Call'}</AppText>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Lock size={11} color={colors.textSecondary} />
            {status ? <AppText variant="caption" color={colors.textSecondary}>{status}</AppText> : <CallTimer since={room.startedAt!} variant="caption" color={colors.textSecondary} />}
          </View>
        </View>
        {room.linkCode ? <IconButton color={colors.text} icon={LinkIcon} label="Share call link" onPress={shareLink} /> : null}
        <IconButton color={colors.text} icon={UserPlus} label="Add participant" onPress={() => (full ? toast(`Calls can have up to ${MAX_CALL_PEOPLE} people`) : nav.push({ pathname: '/new-call', params: { add: '1' } }))} />
      </View>

      {isHost && room.knocking.length ? (
        <View style={{ marginHorizontal: 12, marginBottom: 8, padding: 12, borderRadius: 16, backgroundColor: colors.raised, gap: 10 }}>
          {room.knocking.map((id) => (
            <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Avatar id={id} size={36} />
              <AppText color={colors.text} style={{ flex: 1 }} numberOfLines={1}><AppText color={colors.text} style={{ fontFamily: fonts.semibold }}>{getPerson(id).name}</AppText> wants to join</AppText>
              <Pressable onPress={() => void groupCall.admit(id, false)} accessibilityRole="button" style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
                <AppText style={{ fontFamily: fonts.semibold }} color={colors.textSecondary}>Deny</AppText>
              </Pressable>
              <Pressable onPress={() => void groupCall.admit(id, true)} accessibilityRole="button" style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.accent }}>
                <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>Let in</AppText>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      <View style={{ flex: 1, paddingHorizontal: 8, gap: 8 }}>
        {rows.map((row, i) => (
          <View key={i} style={{ flex: 1, flexDirection: 'row', gap: 8 }}>
            {row.map((t) => <Tile key={t.id || 'me'} id={t.id} room={room} self={t.self} />)}
          </View>
        ))}
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', marginHorizontal: 12, marginTop: 10, marginBottom: insets.bottom + 16, paddingVertical: 12, borderRadius: 30, backgroundColor: 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
        {room.media === 'video'
          ? <RoundBtn icon={SwitchCamera} label="Switch camera" onPress={() => groupCall.switchCamera()} />
          : <RoundBtn icon={Volume2} label="Speaker" on={room.speaker} onPress={() => groupCall.setSpeaker(!room.speaker)} />}
        {room.media === 'video' ? <RoundBtn icon={room.video ? Video : VideoOff} label={room.video ? 'Turn camera off' : 'Turn camera on'} on={!room.video} onPress={() => groupCall.setVideo(!room.video)} /> : null}
        <RoundBtn icon={room.muted ? MicOff : Mic} label={room.muted ? 'Unmute' : 'Mute'} on={room.muted} onPress={() => groupCall.setMuted(!room.muted)} />
        <RoundBtn icon={PhoneOff} label="End call" danger onPress={() => { void groupCall.leave(); leave(); }} />
      </View>
    </View>
  );
}
