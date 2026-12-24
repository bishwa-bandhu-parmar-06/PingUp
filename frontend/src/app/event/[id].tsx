import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Share, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Bell, CalendarDays, Copy, Link as LinkIcon, Pencil, Phone, Share2, ShieldCheck, Trash2, Video, WifiOff, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { withSystemUi } from '@/lib/appLock';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Controls';
import { EventCover } from '@/components/EventCover';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { callEventChangedByMe } from '@/lib/callEventReminders';
import { callInviteText, callLinkUrl, canJoinEvent, eventWhen, reminderLabel, type CallEvent } from '@/lib/callLinks';
import { groupCall } from '@/lib/groupCall';
import { nav } from '@/lib/nav';
import { nowMs } from '@/lib/time';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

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
        toast(t('events.unavailable'));
        router.back();
      });
    return () => { cancelled = true; };
  }, [state.live, state.online, offline, hasPort, id])); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ev) {
    const msg = offline ? { title: t('events.offlineTitle'), sub: t('events.offlineSub'), spin: false }
      : !state.live ? { title: t('events.needAccount'), sub: t('events.needAccountSub'), spin: false }
        : unavailable ? { title: t('events.connecting'), sub: t('events.connectingSub'), spin: true }
          : null;
    return (
      <Screen>
        <Header title={t('events.event')} />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 }}>
          {msg ? (
            <>
              {offline ? <WifiOff size={44} color={colors.textSecondary} /> : msg.spin ? <ActivityIndicator color={colors.accentText} /> : <CalendarDays size={44} color={colors.textSecondary} />}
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
    if (offline || !callControls.group) return toast(t('events.offlineRetry'));
    try {
      setEv(await callControls.group.request<CallEvent>(`/calls/events/${ev.id}/rsvp`, { method: 'PUT', body: { going } }));
      callEventChangedByMe(ev.id);
    } catch {
      toast(t('events.answerFail'));
    }
  };
  const cancel = async () => {
    setConfirm(false);
    if (offline || !callControls.group) return toast(t('events.offlineRetry'));
    try {
      await callControls.group.request(`/calls/events/${ev.id}`, { method: 'DELETE' });
      seen.delete(ev.id);
      callEventChangedByMe(ev.id, 'cancelled');
      toast(t('events.cancelledToast'));
      router.back();
    } catch {
      toast(t('events.cancelFail'));
    }
  };

  return (
    <Screen>
      <Header
        title={t('events.event')}
        right={ev.isHost && !ended && !ev.cancelled ? (
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={Pencil} label={t('events.editEvent')} onPress={() => nav.push({ pathname: '/schedule-call', params: { id: ev.id } })} />
            <IconButton icon={Trash2} label={t('events.cancelEvent')} onPress={() => setConfirm(true)} />
          </View>
        ) : undefined}
      />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        {offline || (!fresh && unavailable) ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', paddingTop: 8, paddingHorizontal: 20 }}>
            {offline ? t('events.offlineDetails') : t('events.lastDetails')}
          </AppText>
        ) : null}
        <View style={{ alignItems: 'center', paddingTop: 12, paddingHorizontal: 20, gap: 10 }}>
          <EventCover cover={ev.cover} size={120} radius={20} />
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 22, textAlign: 'center' }}>{ev.title}</AppText>
          {ev.cancelled ? <AppText color={colors.danger}>{t('events.cancelled')}</AppText> : null}
          {ev.description ? <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{ev.description}</AppText> : null}
        </View>
        <View style={{ marginTop: 12 }}>
          <Info icon={CalendarDays} text={eventWhen(ev.startsAt, ev.endsAt, now)} />
          <Info icon={ev.media === 'video' ? Video : Phone} text={ev.media === 'video' ? t('events.videoCall') : t('events.voiceCall')} sub={ev.requireApproval ? t('events.hostLetsIn') : undefined} />
          {ev.requireApproval ? <Info icon={ShieldCheck} text={t('events.requireApproval')} /> : null}
          <Info icon={Bell} text={t('events.reminderIs', { when: reminderLabel(ev.reminderMinutes) })} />
          <Info icon={LinkIcon} text={url} sub={t('events.tapCopy')} onPress={() => void Clipboard.setStringAsync(url).then(() => toast(t('events.linkCopied')))} />
        </View>

        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 6 }}>
          {t('events.people', { count: ev.guests.length + 1 })}
        </AppText>
        {[{ user: ev.host, going: true as boolean | null, host: true }, ...ev.guests.map((g) => ({ ...g, host: false }))].map((g) => g.user ? (
          <View key={g.user.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 8 }}>
            <Avatar id={g.user.id} size={40} />
            <AppText style={{ flex: 1, fontSize: 16 }} numberOfLines={1}>{g.user.name}</AppText>
            <AppText variant="caption" color={g.going === false ? colors.danger : colors.textSecondary}>{g.host ? t('events.host') : g.going === true ? t('events.going') : g.going === false ? t('events.notGoing') : t('events.invited')}</AppText>
          </View>
        ) : null)}
      </ScrollView>

      {!ev.cancelled && !ended ? (
        <View style={{ paddingHorizontal: 20, paddingTop: 8, gap: 10 }}>
          {!ev.isHost ? (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}><Button title={t('events.going')} variant={ev.going === true ? 'primary' : 'secondary'} onPress={() => void rsvp(true)} /></View>
              <View style={{ flex: 1 }}><Button title={t('events.notGoing')} variant={ev.going === false ? 'primary' : 'secondary'} onPress={() => void rsvp(false)} /></View>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Button title={t('events.shareLink')} variant="secondary" icon={Share2} onPress={() => void withSystemUi(() => Share.share({ message: callInviteText(ev.media, ev.linkCode, `${ev.title} · ${eventWhen(ev.startsAt, ev.endsAt, now)}`) })).catch(() => {})} />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                title={joinable ? t('events.joinCall') : t('events.notStarted')}
                icon={joinable ? (ev.media === 'video' ? Video : Phone) : Copy}
                disabled={!joinable}
                onPress={() => void groupCall.joinLink(ev.linkCode).then((ok) => { if (ok) nav.push('/call/group'); })}
              />
            </View>
          </View>
          {!joinable ? <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('events.join15')}</AppText> : null}
        </View>
      ) : null}
      <BottomInset />

      <ConfirmDialog
        visible={confirm}
        title={t('events.cancelTitle')}
        message={t('events.cancelMsg')}
        confirmLabel={t('events.cancelEvent')}
        onConfirm={() => void cancel()}
        onCancel={() => setConfirm(false)}
      />
    </Screen>
  );
}
