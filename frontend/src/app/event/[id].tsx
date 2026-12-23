import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Share, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Bell, CalendarDays, Copy, Link as LinkIcon, Pencil, Phone, Share2, ShieldCheck, Trash2, Video, WifiOff, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Controls';
import { EventCover } from '@/components/EventCover';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { callInviteText, callLinkUrl, canJoinEvent, eventWhen, reminderLabel, type CallEvent } from '@/lib/callLinks';
import { groupCall } from '@/lib/groupCall';
import { nav } from '@/lib/nav';
import { nowMs } from '@/lib/time';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

function Info({ icon: Icon, text, sub, onPress }: { icon: LucideIcon; text: string; sub?: string; onPress?: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      <Icon size={20} color={colors.textSecondary} />
      <View style={{ flex: 1 }}>
        <AppText style={{ fontSize: 15.5 }}>{text}</AppText>
        {sub ? <AppText variant="caption" color={colors.textSecondary}>{sub}</AppText> : null}
      </View>
    </Pressable>
  );
}

/** events opened in this session: shown again offline (with a note) instead of a spinner */
const seen = new Map<string, CallEvent>();

/** A scheduled call: when, call type, link, guests and their answers; join / RSVP / edit / cancel. */
export default function EventDetail() {
  const { id: raw } = useLocalSearchParams<{ id?: string }>();
  const id = safeId(raw) ?? '';
  const { state, callControls, toast } = useApp();
  const [ev, setEvState] = useState<CallEvent | null>(() => seen.get(id) ?? null);
  const setEv = (e: CallEvent) => { seen.set(e.id, e); setEvState(e); };
  const [confirm, setConfirm] = useState(false);
  const offline = state.live && !state.online;
  // the call service (and so events) isn't available: signed out / demo, or not connected yet
  const hasPort = !!callControls.group;
  const unavailable = !state.live || !hasPort;
  const [fresh, setFresh] = useState(false);

  useFocusEffect(useCallback(() => {
    const port = callControls.group;
    if (!state.live || !port || offline) return;
    let cancelled = false;
    port.request<CallEvent>(`/calls/events/${id}`)
      .then((e) => { if (!cancelled) { setEv(e); setFresh(true); } })
      .catch(() => {
        if (cancelled) return;
        // a dropped connection isn't "this event is gone": keep what's on screen
        if (!state.online) return;
        seen.delete(id);
        toast('This event isn’t available');
        router.back();
      });
    return () => { cancelled = true; };
  }, [state.live, state.online, offline, hasPort, id])); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ev) {
    const msg = offline ? { title: 'You’re offline', sub: 'Connect to the internet to see this event. It loads by itself once you’re back online.' }
      : !state.live ? { title: 'Events need an account', sub: 'Sign in to PingUp to see and join scheduled calls.' }
        : unavailable ? { title: 'Connecting…', sub: 'PingUp is connecting to the call service.' }
          : null;
    return (
      <Screen>
        <Header title="Event" />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 }}>
          {msg ? (
            <>
              {offline ? <WifiOff size={44} color={colors.textSecondary} /> : msg.title === 'Connecting…' ? <ActivityIndicator color={colors.accentText} /> : <CalendarDays size={44} color={colors.textSecondary} />}
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>{msg.title}</AppText>
              <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{msg.sub}</AppText>
            </>
          ) : <ActivityIndicator color={colors.accentText} />}
        </View>
      </Screen>
    );
  }
  const now = nowMs();
  const joinable = canJoinEvent(ev, now);
  const ended = Date.parse(ev.endsAt) <= now;
  const url = callLinkUrl(ev.linkCode);
  const rsvp = async (going: boolean) => {
    if (offline || !callControls.group) return toast('You’re offline — try again when you’re connected');
    try {
      setEv(await callControls.group.request<CallEvent>(`/calls/events/${ev.id}/rsvp`, { method: 'PUT', body: { going } }));
    } catch {
      toast('Couldn’t send your answer');
    }
  };
  const cancel = async () => {
    setConfirm(false);
    if (offline || !callControls.group) return toast('You’re offline — try again when you’re connected');
    try {
      await callControls.group.request(`/calls/events/${ev.id}`, { method: 'DELETE' });
      seen.delete(ev.id);
      toast('Event cancelled — guests were told');
      router.back();
    } catch {
      toast('Couldn’t cancel the event');
    }
  };

  return (
    <Screen>
      <Header
        title="Event"
        right={ev.isHost && !ended && !ev.cancelled ? (
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={Pencil} label="Edit event" onPress={() => nav.push({ pathname: '/schedule-call', params: { id: ev.id } })} />
            <IconButton icon={Trash2} label="Cancel event" onPress={() => setConfirm(true)} />
          </View>
        ) : undefined}
      />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        {offline || (!fresh && unavailable) ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', paddingTop: 8, paddingHorizontal: 20 }}>
            {offline ? 'You’re offline — showing the last details loaded' : 'Showing the last details loaded'}
          </AppText>
        ) : null}
        <View style={{ alignItems: 'center', paddingTop: 12, paddingHorizontal: 20, gap: 10 }}>
          <EventCover cover={ev.cover} size={120} radius={20} />
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 22, textAlign: 'center' }}>{ev.title}</AppText>
          {ev.cancelled ? <AppText color={colors.danger}>Cancelled</AppText> : null}
          {ev.description ? <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{ev.description}</AppText> : null}
        </View>
        <View style={{ marginTop: 12 }}>
          <Info icon={CalendarDays} text={eventWhen(ev.startsAt, ev.endsAt, now)} />
          <Info icon={ev.media === 'video' ? Video : Phone} text={`${ev.media === 'video' ? 'Video' : 'Voice'} call`} sub={ev.requireApproval ? 'The host lets people in' : undefined} />
          {ev.requireApproval ? <Info icon={ShieldCheck} text="Require approval to join call" /> : null}
          <Info icon={Bell} text={`Reminder: ${reminderLabel(ev.reminderMinutes)}`} />
          <Info icon={LinkIcon} text={url} sub="Tap to copy" onPress={() => void Clipboard.setStringAsync(url).then(() => toast('Link copied'))} />
        </View>

        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 6 }}>
          {ev.guests.length + 1} {ev.guests.length ? 'people' : 'person'}
        </AppText>
        {[{ user: ev.host, going: true as boolean | null, host: true }, ...ev.guests.map((g) => ({ ...g, host: false }))].map((g) => g.user ? (
          <View key={g.user.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 8 }}>
            <Avatar id={g.user.id} size={40} />
            <AppText style={{ flex: 1, fontSize: 16 }} numberOfLines={1}>{g.user.name}</AppText>
            <AppText variant="caption" color={g.going === false ? colors.danger : colors.textSecondary}>{g.host ? 'Host' : g.going === true ? 'Going' : g.going === false ? 'Not going' : 'Invited'}</AppText>
          </View>
        ) : null)}
      </ScrollView>

      {!ev.cancelled && !ended ? (
        <View style={{ paddingHorizontal: 20, paddingTop: 8, gap: 10 }}>
          {!ev.isHost ? (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}><Button title="Going" variant={ev.going === true ? 'primary' : 'secondary'} onPress={() => void rsvp(true)} /></View>
              <View style={{ flex: 1 }}><Button title="Not going" variant={ev.going === false ? 'primary' : 'secondary'} onPress={() => void rsvp(false)} /></View>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Button title="Share link" variant="secondary" icon={Share2} onPress={() => void Share.share({ message: callInviteText(ev.media, ev.linkCode, `${ev.title} · ${eventWhen(ev.startsAt, ev.endsAt, now)}`) }).catch(() => {})} />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                title={joinable ? 'Join call' : 'Not started'}
                icon={joinable ? (ev.media === 'video' ? Video : Phone) : Copy}
                disabled={!joinable}
                onPress={() => void groupCall.joinLink(ev.linkCode).then((ok) => { if (ok) nav.push('/call/group'); })}
              />
            </View>
          </View>
          {!joinable ? <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>You can join 15 minutes before it starts.</AppText> : null}
        </View>
      ) : null}
      <BottomInset />

      <ConfirmDialog
        visible={confirm}
        title="Cancel this event?"
        message="Guests will be told it’s cancelled and the call link will stop working."
        confirmLabel="Cancel event"
        onConfirm={() => void cancel()}
        onCancel={() => setConfirm(false)}
      />
    </Screen>
  );
}
