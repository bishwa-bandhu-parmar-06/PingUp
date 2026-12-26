import React, { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useLatest } from '@/components/editor/EditCanvas';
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
import { noteCallsDeleted } from '@/lib/callDeletions';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { shortDateTime, t } from '@/i18n';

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
        accessibilityLabel={t('calls.rowA11y', { name, kind: t(KIND_LABEL[c.direction][c.media]), when: c.when })}
        accessibilityHint={selecting ? undefined : t('calls.longPressSelect')}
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
            <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 14 }}>{c.silenced ? t('calls.silencedWhen', { when: c.when }) : c.when}</AppText>
          </View>
        </View>
      </Pressable>
      {selecting ? null : <IconButton icon={c.media === 'video' ? Video : Phone} label={t('calls.callName', { name })} onPress={onCall} />}
    </View>
  );
}

/** "Missed voice call" … by direction and media */
const KIND_LABEL = {
  missed: { voice: 'calls.missedVoice', video: 'calls.missedVideo' },
  outgoing: { voice: 'calls.outgoingVoice', video: 'calls.outgoingVideo' },
  incoming: { voice: 'calls.incomingVoice', video: 'calls.incomingVideo' },
} as const;

type Row = CallLog & { ids: string[] };
const rowKey = (c: Row) => c.ids.join('|');

/** Calls tab (WhatsApp): shortcuts + favourites, upcoming scheduled calls, recent calls; search; ⋮ menu. */
export default function Calls() {
  const { state, toast, clearCallLogs, refreshCalls, callControls } = useApp();
  // seeing the Calls tab clears the missed-call notifications (and their share of the app icon badge)
  // (through a ref: refreshCalls changes with every store update, and this must run once per visit)
  const latest = useLatest({ refreshCalls });
  useFocusEffect(useCallback(() => { latest().refreshCalls(); nativeNotify.cancelMissedCalls(); }, [latest]));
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
  }, [state.live, state.online, callControls.ready])); // eslint-disable-line react-hooks/exhaustive-deps

  // hardware back ends selecting first
  useFocusEffect(useCallback(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSelected([]); return true; });
    return () => sub.remove();
  }, [selecting]));

  // hardware back closes the search first
  useFocusEffect(useCallback(() => {
    if (!searching) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSearching(false); setQ(''); return true; });
    return () => sub.remove();
  }, [searching]));

  const call = (personId: string, media: 'voice' | 'video') =>
    state.blocked.includes(personId) ? toast(t('calls.unblockToCall', { name: firstName(personId) })) : startCall(personId, media);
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
    noteCallsDeleted(state.callLogs.filter((c) => ids.includes(c.id)), state.chats);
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
    toast(t('calls.deleted', { count: ids.length }));
  };
  const infoCalls = info ? state.callLogs.filter((c) => info.ids.includes(c.id)) : [];
  const people = term ? found.filter((id) => id !== 'me' && !isGroupId(id)).slice(0, 8) : [];

  return (
    <View style={{ flex: 1 }}>
      <Screen>
        {selecting ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8, marginBottom: 6, paddingHorizontal: 8, height: 54 }}>
            <IconButton icon={X} label={t('calls.cancelSelection')} onPress={() => setSelected([])} />
            <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 18 }} accessibilityLiveRegion="polite">{selected.length}</AppText>
            {selectedRows.length === 1 ? <IconButton icon={Info} label={t('calls.callInfo')} onPress={() => { setInfo(selectedRows[0]); setSelected([]); }} /> : null}
            <IconButton icon={Trash2} label={t('calls.deleteSelected')} onPress={() => setConfirmDelete(true)} />
          </View>
        ) : searching ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginHorizontal: 12, marginTop: 8, marginBottom: 6, paddingLeft: 4, paddingRight: 6, height: 54, borderRadius: 27, backgroundColor: colors.raised }}>
            <IconButton icon={ArrowLeft} label={t('calls.closeSearch')} onPress={() => { setSearching(false); setQ(''); }} />
            <TextInput
              value={q}
              onChangeText={setQ}
              autoFocus
              placeholder={t('calls.searchPlaceholder')}
              placeholderTextColor={colors.textTertiary}
              style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 0 }}
              accessibilityLabel={t('calls.searchCalls')}
              returnKeyType="search"
            />
            {q ? <IconButton icon={X} label={t('calls.clear')} onPress={() => setQ('')} /> : null}
          </View>
        ) : (
          <Header
            large title={t('common.calls')}
            right={
              <View style={{ flexDirection: 'row' }}>
                <IconButton icon={Search} label={t('calls.searchCalls')} onPress={() => setSearching(true)} />
                <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenuOpen(true)} />
              </View>
            }
          />
        )}
        <ScrollView contentContainerStyle={{ paddingBottom: 120, flexGrow: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          {!term ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 10, gap: 6, paddingTop: 6, paddingBottom: 14 }}>
              <Shortcut icon={LinkIcon} label={t('calls.callLink')} onPress={() => nav.push('/call-link')} />
              <Shortcut icon={CalendarDays} label={t('calls.schedule')} onPress={() => nav.push('/schedule-call')} />
              <Shortcut icon={Grid3x3} label={t('calls.keypad')} onPress={() => nav.push('/keypad')} />
              {favourites.map((id) => (
                <PressableScale key={id} onPress={() => call(id, 'voice')} onLongPress={() => call(id, 'video')} accessibilityLabel={t('calls.callFavA11y', { name: favName(id) })} style={{ alignItems: 'center', gap: 8, width: 76 }}>
                  <Avatar id={id} size={CIRCLE} />
                  <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{isGroupId(id) ? favName(id) : favName(id).split(' ')[0]}</AppText>
                </PressableScale>
              ))}
              <Shortcut icon={Heart} label={t('calls.favourites')} onPress={() => nav.push('/favourites')} />
            </ScrollView>
          ) : null}

          {!term && upcoming.length ? (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 4 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 20 }}>{t('calls.scheduled')}</AppText>
                <Pressable onPress={() => nav.push({ pathname: '/events', params: { kind: 'scheduled' } })} accessibilityRole="button" hitSlop={10}>
                  <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('calls.seeAll')}</AppText>
                </Pressable>
              </View>
              {upcoming.map((ev) => <EventRow key={ev.id} ev={ev} onPress={() => nav.push({ pathname: '/event/[id]', params: { id: ev.id } })} />)}
            </>
          ) : null}

          {people.length ? (
            <>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 20, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}>{t('calls.contacts')}</AppText>
              {people.map((id) => (
                <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 16, paddingRight: 8, paddingVertical: 8 }}>
                  <Avatar id={id} size={50} />
                  <AppText style={{ flex: 1, fontFamily: fonts.medium, fontSize: 16.5 }} numberOfLines={1}>{getPerson(id).name}</AppText>
                  <IconButton icon={Phone} label={t('calls.voiceCallName', { name: getPerson(id).name })} onPress={() => call(id, 'voice')} />
                  <IconButton icon={Video} label={t('calls.videoCallName', { name: getPerson(id).name })} onPress={() => call(id, 'video')} />
                </View>
              ))}
            </>
          ) : null}

          {logs.length ? <AppText style={{ fontFamily: fonts.semibold, fontSize: 20, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}>{t('calls.recent')}</AppText> : null}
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
            <EmptyState icon={Phone} title={term ? t('calls.noMatch', { q: q.trim() }) : t('calls.noCalls')} sub={term ? undefined : t('calls.noCallsSub')} />
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingTop: 16, paddingHorizontal: 32 }}>
            <Lock size={13} color={colors.textSecondary} />
            <AppText variant="caption" color={colors.textSecondary} style={{ flexShrink: 1, textAlign: 'center' }}>{t('calls.encrypted')}</AppText>
          </View>
        </ScrollView>
      </Screen>
      {selecting ? null : <Fab icon={PhoneCall} label={t('calls.newCall')} onPress={() => nav.push('/new-call')} style={{ position: 'absolute', right: 16, bottom: 16 }} />}
      <ConfirmDialog
        visible={confirmDelete}
        title={selectedRows.reduce((n, c) => n + c.ids.length, 0) === 1 ? t('calls.deleteOneTitle') : t('calls.deleteManyTitle')}
        message={t('calls.deleteMsg')}
        confirmLabel={t('common.delete')}
        onConfirm={() => void deleteSelected()}
        onCancel={() => setConfirmDelete(false)}
      />
      <BottomSheet visible={!!info} onClose={() => setInfo(null)} title={t('calls.callInfo')}>
        {info ? (
          <View style={{ paddingBottom: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 8 }}>
              <Avatar id={info.personId} size={48} />
              <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 17 }} numberOfLines={1}>{callLogName(info)}</AppText>
              {info.chatId ? <IconButton icon={MessageCircle} label={t('common.message')} onPress={() => { const c = info; setInfo(null); open(c); }} /> : null}
              <IconButton icon={Phone} label={t('calls.voiceCall')} onPress={() => { const c = info; setInfo(null); if (c.isGroup && !c.chatId && c.participants?.length) startGroupCall(c.participants, 'voice'); else call(c.personId, 'voice'); }} />
              <IconButton icon={Video} label={t('calls.videoCall')} onPress={() => { const c = info; setInfo(null); if (c.isGroup && !c.chatId && c.participants?.length) startGroupCall(c.participants, 'video'); else call(c.personId, 'video'); }} />
            </View>
            {(infoCalls.length ? infoCalls : [info]).map((c) => {
              const missed = c.direction === 'missed';
              const Arrow = c.direction === 'outgoing' ? ArrowUpRight : ArrowDownLeft;
              const label = t(KIND_LABEL[c.direction][c.media]);
              const when = c.at ? shortDateTime(c.at) : c.when;
              return (
                <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 8 }}>
                  <Arrow size={18} color={missed ? colors.danger : colors.textSecondary} />
                  <View style={{ flex: 1 }}>
                    <AppText color={missed ? colors.danger : colors.text}>{label}</AppText>
                    <AppText variant="caption" color={colors.textSecondary}>{when}</AppText>
                  </View>
                  <AppText variant="caption" color={colors.textSecondary}>{c.durationSec ? fmtCallDuration(c.durationSec) : missed ? '' : t('calls.notAnswered')}</AppText>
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
          { label: t('calls.clearLog'), onPress: () => (state.callLogs.length ? setConfirmClear(true) : toast(t('calls.logEmpty'))) },
          { label: t('calls.scheduledCalls'), onPress: () => nav.push({ pathname: '/events', params: { kind: 'scheduled' } }) },
          { label: t('calls.events'), onPress: () => nav.push('/events') },
          { label: t('common.settings'), onPress: () => nav.push('/call-settings') },
        ]}
      />
      <ConfirmDialog
        visible={confirmClear}
        title={t('calls.clearTitle')}
        message={t('calls.clearMsg')}
        confirmLabel={t('calls.clear')}
        onConfirm={() => { setConfirmClear(false); clearCallLogs(); toast(t('calls.logCleared')); }}
        onCancel={() => setConfirmClear(false)}
      />
    </View>
  );
}
