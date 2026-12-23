import React, { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { BackHandler, Pressable, ScrollView, TextInput, View } from 'react-native';
import {
  ArrowDownLeft, ArrowLeft, ArrowUpRight, CalendarDays, Check, EllipsisVertical, Grid3x3, Heart, Info, Link as LinkIcon, Lock, MessageCircle, Phone, PhoneCall, Search, Trash2, Users, Video, X,
  type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, Fab } from '@/components/Controls';
import { EventRow } from '@/components/EventRow';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/Motion';
import { Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog, PopupMenu } from '@/components/Sheets';
import { firstName, getPerson } from '@/data/people';
import type { CallLog } from '@/data/types';
import type { CallEvent } from '@/lib/callLinks';
import { useCallFavourites } from '@/lib/callPrefs';
import { isGroupId, startCall, startGroupCall } from '@/lib/calls';
import { callLogName, fmtCallDuration, groupCallLogs } from '@/lib/callsUi';
import { nativeNotify } from '@/lib/nativeNotify';
import { nav } from '@/lib/nav';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const CIRCLE = 64;

function Shortcut({ icon: Icon, label, onPress }: { icon: LucideIcon; label: string; onPress: () => void }) {
  return (
    <PressableScale onPress={onPress} accessibilityLabel={label} style={{ alignItems: 'center', gap: 8, width: 76 }}>
      <View style={{ width: CIRCLE, height: CIRCLE, borderRadius: CIRCLE / 2, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={24} color={colors.text} />
      </View>
      <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{label}</AppText>
    </PressableScale>
  );
}

/** One call log row. Tap opens the chat; long-press starts selecting (then taps add / remove rows) for Delete or
 *  Call info, like WhatsApp. */
function CallRow({ c, onCall, onOpen, onLongPress, selecting, selected }: {
  c: CallLog; onCall: () => void; onOpen: () => void; onLongPress: () => void; selecting: boolean; selected: boolean;
}) {
  const missed = c.direction === 'missed';
  const Arrow = c.direction === 'outgoing' ? ArrowUpRight : ArrowDownLeft;
  const name = callLogName(c);
  const adhoc = c.isGroup && !c.chatId;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 16, paddingRight: 8, paddingVertical: 9, backgroundColor: selected ? colors.selection : undefined }}>
      <Pressable
        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, minWidth: 0 }}
        onPress={onOpen}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityRole={selecting ? 'checkbox' : 'button'}
        accessibilityState={selecting ? { checked: selected } : undefined}
        accessibilityLabel={`${name}, ${c.direction} ${c.media} call, ${c.when}`}
        accessibilityHint={selecting ? undefined : 'Long-press to select'}
      >
        <View>
          {adhoc ? (
            <View style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}><Users size={22} color={colors.textSecondary} /></View>
          ) : <Avatar id={c.personId} size={50} />}
          {selected ? (
            <View style={{ position: 'absolute', right: -2, bottom: -2, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Check size={13} color={colors.white} strokeWidth={3} />
            </View>
          ) : null}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 16.5 }} numberOfLines={1} color={missed ? colors.danger : colors.text}>
            {name}{c.count && c.count > 1 ? ` (${c.count})` : ''}
          </AppText>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
            <Arrow size={16} color={missed ? colors.danger : colors.textSecondary} strokeWidth={2.2} />
            <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 14 }}>{c.silenced ? `Silenced · ${c.when}` : c.when}</AppText>
          </View>
        </View>
      </Pressable>
      {selecting ? null : <IconButton icon={c.media === 'video' ? Video : Phone} label={`Call ${name}`} onPress={onCall} />}
    </View>
  );
}

type Row = CallLog & { ids: string[] };
const rowKey = (c: Row) => c.ids.join('|');

/** Calls tab (WhatsApp): shortcuts + favourites, upcoming scheduled calls, recent calls; search; ⋮ menu. */
export default function Calls() {
  const { state, toast, clearCallLogs, refreshCalls, callControls } = useApp();
  // seeing the Calls tab clears the missed-call notifications (and their share of the app icon badge)
  useFocusEffect(useCallback(() => { refreshCalls(); nativeNotify.cancelMissedCalls(); }, [refreshCalls]));
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [upcoming, setUpcoming] = useState<CallEvent[]>([]);
  /** multi-select (long-press): selected rows' keys */
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Call info sheet for one row */
  const [info, setInfo] = useState<Row | null>(null);
  /** deleted here: hidden at once (the server catches up, or it was a demo log) */
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const selecting = selected.length > 0;
  const saved = useCallFavourites(state.live);
  // favourites (people and groups) sit between Keypad and the Favourites button, in the user's order
  const favourites = saved.slice(0, 12);
  const { book } = useContacts();
  const favName = (id: string) => (book?.onPingUp.find((r) => r.user.id === id)?.contactName.trim() || getPerson(id).name);
  const term = q.trim().toLowerCase();
  const { ids: found } = usePeople(searching ? q : '');

  // upcoming scheduled calls (hosted or invited), refreshed on focus
  useFocusEffect(useCallback(() => {
    const port = callControls.group;
    if (!state.live || !port) return;
    let cancelled = false;
    port.request<{ events: CallEvent[] }>('/calls/events').then((r) => { if (!cancelled) setUpcoming(r.events.slice(0, 3)); }).catch(() => {});
    return () => { cancelled = true; };
  }, [state.live])); // eslint-disable-line react-hooks/exhaustive-deps

  // hardware back ends selecting first
  useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSelected([]); return true; });
    return () => sub.remove();
  }, [selecting]);

  // hardware back closes the search first
  useEffect(() => {
    if (!searching) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSearching(false); setQ(''); return true; });
    return () => sub.remove();
  }, [searching]);

  const call = (personId: string, media: 'voice' | 'video') =>
    state.blocked.includes(personId) ? toast(`Unblock ${firstName(personId)} to call`) : startCall(personId, media);
  const callAgain = (c: CallLog) => {
    if (c.isGroup && !c.chatId && c.participants?.length) return startGroupCall(c.participants, c.media);
    call(c.personId, c.media);
  };
  const open = (c: CallLog) => {
    if (c.chatId) nav.push({ pathname: '/chat/[id]', params: { id: c.chatId } });
    else callAgain(c);
  };

  const logs = groupCallLogs(state.callLogs.filter((c) => !hidden.has(c.id) && (!term || callLogName(c).toLowerCase().includes(term))));
  const toggle = (c: Row) => {
    const k = rowKey(c);
    setSelected((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]));
  };
  const selectedRows = logs.filter((c) => selected.includes(rowKey(c)));
  const deleteSelected = async () => {
    const ids = selectedRows.flatMap((c) => c.ids);
    setConfirmDelete(false);
    setSelected([]);
    if (!ids.length) return;
    setHidden((h) => new Set([...h, ...ids]));
    const port = callControls.group;
    if (state.live && port) {
      const r = await port.emit('call:log-delete', { callIds: ids });
      if (!r.ok) {
        // put them back: the log on the server still has them
        setHidden((h) => new Set([...h].filter((id) => !ids.includes(id))));
        return toast(r.error.message);
      }
      refreshCalls();
    }
    toast(ids.length === 1 ? 'Call deleted' : `${ids.length} calls deleted`);
  };
  const infoCalls = info ? state.callLogs.filter((c) => info.ids.includes(c.id)) : [];
  const people = term ? found.filter((id) => id !== 'me' && !isGroupId(id)).slice(0, 8) : [];

  return (
    <View style={{ flex: 1 }}>
      <Screen>
        {selecting ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8, marginBottom: 6, paddingHorizontal: 8, height: 54 }}>
            <IconButton icon={X} label="Cancel selection" onPress={() => setSelected([])} />
            <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 18 }} accessibilityLiveRegion="polite">{selected.length}</AppText>
            {selectedRows.length === 1 ? <IconButton icon={Info} label="Call info" onPress={() => { setInfo(selectedRows[0]); setSelected([]); }} /> : null}
            <IconButton icon={Trash2} label="Delete selected calls" onPress={() => setConfirmDelete(true)} />
          </View>
        ) : searching ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginHorizontal: 12, marginTop: 8, marginBottom: 6, paddingLeft: 4, paddingRight: 6, height: 54, borderRadius: 27, backgroundColor: colors.raised }}>
            <IconButton icon={ArrowLeft} label="Close search" onPress={() => { setSearching(false); setQ(''); }} />
            <TextInput
              value={q}
              onChangeText={setQ}
              autoFocus
              placeholder="Name, number, @username"
              placeholderTextColor={colors.textTertiary}
              style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 0 }}
              accessibilityLabel="Search calls"
              returnKeyType="search"
            />
            {q ? <IconButton icon={X} label="Clear" onPress={() => setQ('')} /> : null}
          </View>
        ) : (
          <Header
            large title="Calls"
            right={
              <View style={{ flexDirection: 'row' }}>
                <IconButton icon={Search} label="Search calls" onPress={() => setSearching(true)} />
                <IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenuOpen(true)} />
              </View>
            }
          />
        )}
        <ScrollView contentContainerStyle={{ paddingBottom: 120, flexGrow: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          {!term ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 10, gap: 6, paddingTop: 6, paddingBottom: 14 }}>
              <Shortcut icon={LinkIcon} label="Call link" onPress={() => nav.push('/call-link')} />
              <Shortcut icon={CalendarDays} label="Schedule" onPress={() => nav.push('/schedule-call')} />
              <Shortcut icon={Grid3x3} label="Keypad" onPress={() => nav.push('/keypad')} />
              {favourites.map((id) => (
                <PressableScale key={id} onPress={() => call(id, 'voice')} onLongPress={() => call(id, 'video')} accessibilityLabel={`Call ${favName(id)}. Long-press for a video call`} style={{ alignItems: 'center', gap: 8, width: 76 }}>
                  <Avatar id={id} size={CIRCLE} />
                  <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{isGroupId(id) ? favName(id) : favName(id).split(' ')[0]}</AppText>
                </PressableScale>
              ))}
              <Shortcut icon={Heart} label="Favourites" onPress={() => nav.push('/favourites')} />
            </ScrollView>
          ) : null}

          {!term && upcoming.length ? (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 4 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 20 }}>Scheduled</AppText>
                <Pressable onPress={() => nav.push({ pathname: '/events', params: { kind: 'scheduled' } })} accessibilityRole="button" hitSlop={10}>
                  <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>See all</AppText>
                </Pressable>
              </View>
              {upcoming.map((ev) => <EventRow key={ev.id} ev={ev} onPress={() => nav.push({ pathname: '/event/[id]', params: { id: ev.id } })} />)}
            </>
          ) : null}

          {people.length ? (
            <>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 20, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}>Contacts</AppText>
              {people.map((id) => (
                <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 16, paddingRight: 8, paddingVertical: 8 }}>
                  <Avatar id={id} size={50} />
                  <AppText style={{ flex: 1, fontFamily: fonts.medium, fontSize: 16.5 }} numberOfLines={1}>{getPerson(id).name}</AppText>
                  <IconButton icon={Phone} label={`Voice call ${getPerson(id).name}`} onPress={() => call(id, 'voice')} />
                  <IconButton icon={Video} label={`Video call ${getPerson(id).name}`} onPress={() => call(id, 'video')} />
                </View>
              ))}
            </>
          ) : null}

          {logs.length ? <AppText style={{ fontFamily: fonts.semibold, fontSize: 20, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}>Recent</AppText> : null}
          {logs.map((c) => (
            <CallRow
              key={rowKey(c)}
              c={c}
              selecting={selecting}
              selected={selected.includes(rowKey(c))}
              onCall={() => callAgain(c)}
              onOpen={() => (selecting ? toggle(c) : open(c))}
              onLongPress={() => toggle(c)}
            />
          ))}
          {!logs.length && !people.length ? (
            <EmptyState icon={Phone} title={term ? `No calls match “${q.trim()}”` : 'No calls yet'} sub={term ? undefined : 'Start a call with the button below.'} />
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingTop: 16, paddingHorizontal: 32 }}>
            <Lock size={13} color={colors.textSecondary} />
            <AppText variant="caption" color={colors.textSecondary} style={{ flexShrink: 1, textAlign: 'center' }}>Calls are encrypted in transit, phone to phone</AppText>
          </View>
        </ScrollView>
      </Screen>
      {selecting ? null : <Fab icon={PhoneCall} label="New call" onPress={() => nav.push('/new-call')} style={{ position: 'absolute', right: 16, bottom: 16 }} />}
      <ConfirmDialog
        visible={confirmDelete}
        title={selectedRows.reduce((n, c) => n + c.ids.length, 0) === 1 ? 'Delete this call?' : 'Delete these calls?'}
        message="They’re removed from your call log only. It can’t be undone."
        confirmLabel="Delete"
        onConfirm={() => void deleteSelected()}
        onCancel={() => setConfirmDelete(false)}
      />
      <BottomSheet visible={!!info} onClose={() => setInfo(null)} title="Call info">
        {info ? (
          <View style={{ paddingBottom: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 8 }}>
              <Avatar id={info.personId} size={48} />
              <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 17 }} numberOfLines={1}>{callLogName(info)}</AppText>
              {info.chatId ? <IconButton icon={MessageCircle} label="Message" onPress={() => { const c = info; setInfo(null); open(c); }} /> : null}
              <IconButton icon={Phone} label="Voice call" onPress={() => { const c = info; setInfo(null); if (c.isGroup && !c.chatId && c.participants?.length) startGroupCall(c.participants, 'voice'); else call(c.personId, 'voice'); }} />
              <IconButton icon={Video} label="Video call" onPress={() => { const c = info; setInfo(null); if (c.isGroup && !c.chatId && c.participants?.length) startGroupCall(c.participants, 'video'); else call(c.personId, 'video'); }} />
            </View>
            {(infoCalls.length ? infoCalls : [info]).map((c) => {
              const missed = c.direction === 'missed';
              const Arrow = c.direction === 'outgoing' ? ArrowUpRight : ArrowDownLeft;
              const label = missed ? `Missed ${c.media} call` : `${c.direction === 'outgoing' ? 'Outgoing' : 'Incoming'} ${c.media} call`;
              const when = c.at ? new Date(c.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : c.when;
              return (
                <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 8 }}>
                  <Arrow size={18} color={missed ? colors.danger : colors.textSecondary} />
                  <View style={{ flex: 1 }}>
                    <AppText color={missed ? colors.danger : colors.text}>{label}</AppText>
                    <AppText variant="caption" color={colors.textSecondary}>{when}</AppText>
                  </View>
                  <AppText variant="caption" color={colors.textSecondary}>{c.durationSec ? fmtCallDuration(c.durationSec) : missed ? '' : 'Not answered'}</AppText>
                </View>
              );
            })}
          </View>
        ) : null}
      </BottomSheet>
      <PopupMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={[
          { label: 'Clear call log', onPress: () => (state.callLogs.length ? setConfirmClear(true) : toast('Your call log is already empty')) },
          { label: 'Scheduled calls', onPress: () => nav.push({ pathname: '/events', params: { kind: 'scheduled' } }) },
          { label: 'Events', onPress: () => nav.push('/events') },
          { label: 'Settings', onPress: () => nav.push('/call-settings') },
        ]}
      />
      <ConfirmDialog
        visible={confirmClear}
        title="Clear call log?"
        message="This removes your whole call history from this account. It can’t be undone."
        confirmLabel="Clear"
        onConfirm={() => { setConfirmClear(false); clearCallLogs(); toast('Call log cleared'); }}
        onCancel={() => setConfirmClear(false)}
      />
    </View>
  );
}
