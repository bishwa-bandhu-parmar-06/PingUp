import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ArrowRight, Bell, CalendarDays, Camera, Check, ImagePlus, Images, Link as LinkIcon, Phone, ShieldCheck, User, UserRoundCheck, Video, X, type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button, Toggle } from '@/components/Controls';
import { EventCover } from '@/components/EventCover';
import { Radio } from '@/components/GroupBits';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { Screen } from '@/components/Screen';
import { BottomSheet } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import type { UserId } from '@/data/types';
import {
  COVERS, dayLabel, nextHalfHour, REMINDERS, reminderLabel, timeLabel, type CallEvent, type Reminder,
} from '@/lib/callLinks';
import { isGroupId } from '@/lib/calls';
import { seenOnce } from '@/lib/callPrefs';
import { MAX_CALL_PEOPLE } from '@/lib/groupCall';
import { dateChoices, openNativePicker, timeChoices } from '@/lib/datePicker';
import { prepareImage } from '@/lib/imagePrep';
import { nav } from '@/lib/nav';
import { nowMs } from '@/lib/time';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const MAX_GUESTS = MAX_CALL_PEOPLE - 1;

function Line({ icon: Icon, children, onPress, right }: { icon: LucideIcon; children: React.ReactNode; onPress?: () => void; right?: React.ReactNode }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 20, paddingHorizontal: 20, paddingVertical: 16, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      <Icon size={22} color={colors.textSecondary} />
      <View style={{ flex: 1 }}>{children}</View>
      {right}
    </Pressable>
  );
}

/** Calls → Schedule call (WhatsApp "Create event"): cover picture, name, description, start / end, call type,
 *  require approval, reminder, hosted by; then invite people (up to 3) and create. `?id=` edits an event you host. */
export default function ScheduleCall() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { state, callControls, toast } = useApp();
  const port = callControls.group;
  const editing = !!id;
  const [loading, setLoading] = useState(editing);
  const [intro, setIntro] = useState(false);
  const [title, setTitle] = useState(`${state.profile.name || 'My'}’s call`);
  const [desc, setDesc] = useState('');
  const [cover, setCover] = useState<string | null>(null);
  const [localCover, setLocalCover] = useState<string | null>(null);
  const [start, setStart] = useState(() => nextHalfHour(nowMs()));
  const [end, setEnd] = useState(() => new Date(nextHalfHour(nowMs()).getTime() + 30 * 60_000));
  const [media, setMedia] = useState<'voice' | 'video'>('video');
  const [approval, setApproval] = useState(false);
  const [reminder, setReminder] = useState<Reminder>(15);
  const [guests, setGuests] = useState<UserId[]>([]);
  const [sheet, setSheet] = useState<null | 'cover' | 'type' | 'reminder' | 'guests'>(null);
  const [pendingType, setPendingType] = useState<'voice' | 'video'>('video');
  /** in-app date / time list when this build doesn't have Android's picker yet */
  const [fallback, setFallback] = useState<null | { which: 'start' | 'end'; mode: 'date' | 'time' }>(null);
  const [saving, setSaving] = useState(false);
  const loaded = useRef(false);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    if (!editing) {
      void seenOnce('schedule-call-intro').then((seen) => { if (!seen) setIntro(true); });
      return;
    }
    if (!port) { toast('Scheduling needs the PingUp server'); router.back(); return; }
    void port.request<CallEvent>(`/calls/events/${id}`).then((ev) => {
      setTitle(ev.title); setDesc(ev.description ?? ''); setCover(ev.cover); setStart(new Date(ev.startsAt)); setEnd(new Date(ev.endsAt));
      setMedia(ev.media); setApproval(ev.requireApproval); setReminder(ev.reminderMinutes); setGuests(ev.guests.map((g) => g.user.id));
      setLoading(false);
    }).catch(() => { toast('Couldn’t load this event'); router.back(); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** apply a picked date or time; moving the start keeps the length of the call */
  const apply = (which: 'start' | 'end', mode: 'date' | 'time', d: Date) => {
    const next = new Date(which === 'start' ? start : end);
    if (mode === 'date') next.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
    else next.setHours(d.getHours(), d.getMinutes(), 0, 0);
    if (which === 'start') {
      const len = end.getTime() - start.getTime();
      setStart(next);
      setEnd(new Date(next.getTime() + Math.max(len, 15 * 60_000)));
    } else setEnd(next);
  };
  /** Android's own date / time pickers (or the in-app list on a build without them). */
  const pick = (which: 'start' | 'end', mode: 'date' | 'time') => {
    const opened = openNativePicker({
      value: which === 'start' ? start : end, mode, minimumDate: mode === 'date' ? new Date(nowMs()) : undefined,
      onPick: (d) => apply(which, mode, d),
    });
    if (!opened) setFallback({ which, mode });
  };

  const pickPhoto = async (from: 'camera' | 'gallery') => {
    setSheet(null);
    const perm = from === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : null; // the gallery is Android's own photo picker
    if (perm && !perm.granted) return toast('Allow camera access to take a cover photo');
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.9 };
    const r = from === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    const a = r.canceled ? null : r.assets[0];
    if (a) { setLocalCover(a.uri); setCover(a.uri); }
  };

  const problem = !title.trim() ? 'Give your call a name'
    : end.getTime() <= start.getTime() ? 'The end time must be after the start time'
      : end.getTime() < nowMs() ? 'This time has already passed'
        : end.getTime() - start.getTime() > 24 * 3600_000 ? 'Calls can be scheduled for up to 24 hours' : null;

  const save = async () => {
    if (problem) return toast(problem);
    if (!port) return toast('Scheduling needs the PingUp server');
    setSaving(true);
    try {
      let coverUrl = cover;
      if (localCover && cover === localCover) {
        const p = await prepareImage({ uri: localCover }, 'avatar');
        coverUrl = await port.uploadCover(p.uri);
      }
      const body = {
        title: title.trim(), description: desc.trim() || null, cover: coverUrl, startsAt: start.toISOString(), endsAt: end.toISOString(),
        media, requireApproval: approval, reminderMinutes: reminder, guestIds: guests,
      };
      const ev = await port.request<CallEvent>(editing ? `/calls/events/${id}` : '/calls/events', { method: editing ? 'PUT' : 'POST', body });
      toast(editing ? 'Event updated' : 'Call scheduled');
      router.dismiss();
      if (!editing) nav.push({ pathname: '/event/[id]', params: { id: ev.id } });
    } catch (e) {
      toast((e as Error).message || 'Couldn’t save — check your connection');
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Screen>
        <Header title="Edit event" />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.accentText} /></View>
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title={editing ? 'Edit event' : 'Create event'} />
      <ScrollView contentContainerStyle={{ paddingBottom: 120 }} keyboardShouldPersistTaps="handled">
        <View style={{ paddingHorizontal: 20, paddingTop: 8 }}>
          <Pressable onPress={() => setSheet('cover')} accessibilityRole="button" accessibilityLabel="Cover picture" style={{ alignSelf: 'flex-start' }}>
            {cover ? <EventCover cover={cover} size={64} /> : (
              <View style={{ width: 64, height: 64, borderRadius: 12, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
                <ImagePlus size={26} color={colors.textSecondary} />
              </View>
            )}
          </Pressable>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12 }}>
            <TextInput
              value={title}
              onChangeText={setTitle}
              maxLength={100}
              placeholder="Event name"
              placeholderTextColor={colors.textTertiary}
              style={{ flex: 1, color: colors.text, fontFamily: fonts.medium, fontSize: 26, paddingVertical: 4 }}
              accessibilityLabel="Event name"
            />
            {title ? <IconButton icon={X} label="Clear name" onPress={() => setTitle('')} /> : null}
          </View>
          <TextInput
            value={desc}
            onChangeText={setDesc}
            maxLength={1024}
            multiline
            placeholder="Description (optional)"
            placeholderTextColor={colors.textTertiary}
            style={{ color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 8 }}
            accessibilityLabel="Description"
          />
        </View>
        <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 8 }} />

        {(['start', 'end'] as const).map((w) => {
          const d = w === 'start' ? start : end;
          return (
            <View key={w} style={{ flexDirection: 'row', alignItems: 'center', gap: 20, paddingHorizontal: 20, paddingVertical: 6 }}>
              <CalendarDays size={22} color={colors.textSecondary} />
              <Pressable onPress={() => pick(w, 'date')} accessibilityRole="button" accessibilityLabel={`${w === 'start' ? 'Start' : 'End'} date, ${dayLabel(d)}`} style={{ flex: 1, paddingVertical: 12 }}>
                <AppText style={{ fontSize: 16 }}>{dayLabel(d)}</AppText>
              </Pressable>
              <Pressable onPress={() => pick(w, 'time')} accessibilityRole="button" accessibilityLabel={`${w === 'start' ? 'Start' : 'End'} time, ${timeLabel(d)}`} style={{ paddingVertical: 12, paddingLeft: 12 }}>
                <AppText style={{ fontSize: 16 }}>{timeLabel(d)}</AppText>
              </Pressable>
            </View>
          );
        })}
        <Line icon={media === 'video' ? Video : Phone} onPress={() => { setPendingType(media); setSheet('type'); }}>
          <AppText style={{ fontSize: 16 }}>Call type</AppText>
          <AppText variant="caption" color={colors.textSecondary}>{media === 'video' ? 'Video' : 'Voice'}</AppText>
        </Line>
        <Line icon={ShieldCheck} right={<Toggle value={approval} onChange={setApproval} label="Require approval to join call" />}>
          <AppText style={{ fontSize: 16 }}>Require approval to join call</AppText>
        </Line>
        <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 8 }} />
        <Line icon={Bell} onPress={() => setSheet('reminder')}>
          <AppText style={{ fontSize: 16 }}>Reminder</AppText>
          <AppText variant="caption" color={colors.textSecondary}>{reminderLabel(reminder)}</AppText>
        </Line>
        <Line icon={UserRoundCheck} onPress={() => setSheet('guests')}>
          <AppText style={{ fontSize: 16 }}>Invite people</AppText>
          <AppText variant="caption" color={colors.textSecondary}>{guests.length ? guests.map((g) => getPerson(g).name).join(', ') : `Up to ${MAX_GUESTS} people · or share the call link`}</AppText>
        </Line>
        <Line icon={User}>
          <AppText style={{ fontSize: 16 }}>Hosted by</AppText>
          <AppText variant="caption" color={colors.textSecondary}>{state.profile.name}</AppText>
          <AppText variant="caption" color={colors.textSecondary}>
            Your name on PingUp. Edit in{' '}
            <AppText variant="caption" style={{ fontFamily: fonts.semibold }} color={colors.accentText} onPress={() => nav.push('/profile-setup')}>Settings</AppText>.
          </AppText>
        </Line>
        <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 8 }} />
        <Line icon={LinkIcon}>
          <AppText variant="caption" color={colors.textSecondary}>
            Scheduling details will be visible to guests and the PingUp server.{' '}
            <AppText variant="caption" style={{ fontFamily: fonts.semibold }} color={colors.accentText} onPress={() => nav.push('/event-privacy')}>Learn more</AppText>
          </AppText>
        </Line>
      </ScrollView>

      <Pressable
        onPress={() => void save()}
        disabled={saving}
        accessibilityRole="button"
        accessibilityLabel={editing ? 'Save event' : 'Create event'}
        style={{ position: 'absolute', right: 16, bottom: 24, width: 60, height: 60, borderRadius: 18, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', opacity: problem ? 0.6 : 1 }}
      >
        {saving ? <ActivityIndicator color={colors.accentText} /> : editing ? <Check size={26} color={colors.accentText} /> : <ArrowRight size={26} color={colors.accentText} />}
      </Pressable>

      {/* first time: what scheduled calls are */}
      <BottomSheet visible={intro} onClose={() => setIntro(false)}>
        <View style={{ alignItems: 'center', paddingHorizontal: 24, paddingTop: 8 }}>
          <View style={{ width: 96, height: 96, borderRadius: 28, backgroundColor: colors.accentTint, alignItems: 'center', justifyContent: 'center' }}>
            <CalendarDays size={48} color={colors.accentText} />
          </View>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 22, textAlign: 'center', marginTop: 18 }}>Calls you can schedule with anyone</AppText>
        </View>
        <View style={{ paddingHorizontal: 24, paddingTop: 18, gap: 16 }}>
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <LinkIcon size={22} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <AppText style={{ fontFamily: fonts.semibold }}>Get a link you can share</AppText>
              <AppText variant="caption" color={colors.textSecondary}>Send guests an invite link to join from PingUp.</AppText>
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <CalendarDays size={22} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <AppText style={{ fontFamily: fonts.semibold }}>Do everything in one place</AppText>
              <AppText variant="caption" color={colors.textSecondary}>Find calls you’re hosting or invited to in Events.</AppText>
            </View>
          </View>
          <AppText variant="micro" color={colors.textSecondary} style={{ textAlign: 'center' }}>
            Scheduling details are visible to guests and the PingUp server. Your messages and calls stay private.
          </AppText>
        </View>
        <View style={{ padding: 20 }}><Button title="Continue" onPress={() => setIntro(false)} /></View>
      </BottomSheet>

      {/* Cover picture: camera, gallery, none, built-in drawings */}
      <BottomSheet visible={sheet === 'cover'} onClose={() => setSheet(null)} title="Cover picture">
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 28, paddingVertical: 8 }}>
          {([['camera', Camera, 'Camera'], ['gallery', Images, 'Gallery']] as const).map(([k, Icon, label]) => (
            <Pressable key={k} onPress={() => void pickPhoto(k)} accessibilityRole="button" style={{ alignItems: 'center', gap: 6 }}>
              <View style={{ width: 64, height: 52, borderRadius: 26, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}><Icon size={22} color={colors.text} /></View>
              <AppText variant="caption">{label}</AppText>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16, paddingBottom: 16 }}>
          <Pressable onPress={() => { setCover(null); setLocalCover(null); setSheet(null); }} accessibilityRole="button" accessibilityLabel="No cover"
            style={{ width: '48%', aspectRatio: 1.6, borderRadius: 14, backgroundColor: colors.raised, borderWidth: cover ? 0 : 2, borderColor: colors.text, alignItems: 'center', justifyContent: 'center' }}>
            <AppText style={{ fontFamily: fonts.semibold }}>None</AppText>
          </Pressable>
          {COVERS.map((c) => {
            const on = cover === `preset:${c.key}`;
            return (
              <Pressable key={c.key} onPress={() => { setCover(`preset:${c.key}`); setLocalCover(null); setSheet(null); }} accessibilityRole="button" accessibilityLabel={`Cover ${c.key}`} style={{ width: '48%', aspectRatio: 1.6 }}>
                <LinearGradient colors={[...c.colors]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ flex: 1, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: on ? 2 : 0, borderColor: colors.text }}>
                  <AppText style={{ fontSize: 40 }}>{c.emoji}</AppText>
                </LinearGradient>
              </Pressable>
            );
          })}
        </View>
      </BottomSheet>

      <BottomSheet visible={sheet === 'type'} onClose={() => setSheet(null)} title="Select a call type">
        <Radio label="Video" on={pendingType === 'video'} onPress={() => setPendingType('video')} />
        <Radio label="Voice" on={pendingType === 'voice'} onPress={() => setPendingType('voice')} />
        <View style={{ padding: 20 }}><Button title="OK" onPress={() => { setMedia(pendingType); setSheet(null); }} /></View>
      </BottomSheet>

      <BottomSheet visible={sheet === 'reminder'} onClose={() => setSheet(null)} title="Reminder">
        <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', paddingBottom: 6 }}>Guests also get notified at the time of the call.</AppText>
        {REMINDERS.map((r) => <Radio key={String(r.value)} label={r.label} on={reminder === r.value} onPress={() => { setReminder(r.value); setSheet(null); }} />)}
        <View style={{ height: 16 }} />
      </BottomSheet>

      <BottomSheet visible={!!fallback} onClose={() => setFallback(null)} title={fallback?.mode === 'time' ? 'Pick a time' : 'Pick a date'}>
        <FlatList
          style={{ maxHeight: 420 }}
          data={fallback?.mode === 'time'
            ? timeChoices().map(({ h, m }) => { const d = new Date(fallback.which === 'start' ? start : end); d.setHours(h, m, 0, 0); return d; })
            : dateChoices(nowMs())}
          keyExtractor={(d) => String(d.getTime())}
          initialScrollIndex={fallback?.mode === 'time' ? Math.max(0, Math.min(95, (fallback.which === 'start' ? start : end).getHours() * 4)) : 0}
          getItemLayout={(_, i) => ({ length: 50, offset: 50 * i, index: i })}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => { if (fallback) apply(fallback.which, fallback.mode, item); setFallback(null); }}
              accessibilityRole="button"
              style={({ pressed }) => ({ height: 50, justifyContent: 'center', paddingHorizontal: 24, backgroundColor: pressed ? colors.raised : 'transparent' })}
            >
              <AppText style={{ fontSize: 16 }}>{fallback?.mode === 'time' ? timeLabel(item) : dayLabel(item)}</AppText>
            </Pressable>
          )}
        />
        <View style={{ height: 12 }} />
      </BottomSheet>

      <GuestSheet visible={sheet === 'guests'} onClose={() => setSheet(null)} picked={guests} onChange={setGuests} />
    </Screen>
  );
}

function GuestSheet({ visible, onClose, picked, onChange }: { visible: boolean; onClose: () => void; picked: UserId[]; onChange: (ids: UserId[]) => void }) {
  const { toast } = useApp();
  const { book } = useContacts();
  const { ids: people } = usePeople('');
  const list = useMemo(() => {
    const ids = [...(book?.onPingUp ?? []).map((r) => r.user.id), ...people];
    return [...new Set(ids)].filter((id) => id !== 'me' && !isGroupId(id));
  }, [book, people]);
  const toggle = (id: UserId) => {
    if (picked.includes(id)) return onChange(picked.filter((x) => x !== id));
    if (picked.length >= MAX_GUESTS) return toast(`You can invite up to ${MAX_GUESTS} people`);
    onChange([...picked, id]);
  };
  return (
    <BottomSheet visible={visible} onClose={onClose} title={`Invite people (${picked.length}/${MAX_GUESTS})`}>
      <FlatList
        style={{ maxHeight: 420 }}
        data={list}
        keyExtractor={(id) => id}
        ListEmptyComponent={<AppText color={colors.textSecondary} style={{ padding: 20, textAlign: 'center' }}>No contacts on PingUp yet — you can share the call link instead.</AppText>}
        renderItem={({ item }) => {
          const on = picked.includes(item);
          return (
            <Pressable onPress={() => toggle(item)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 9, backgroundColor: pressed ? colors.raised : 'transparent' })}>
              <Avatar id={item} size={42} />
              <AppText style={{ flex: 1, fontSize: 16 }} numberOfLines={1}>{getPerson(item).name}</AppText>
              <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: on ? 0 : 2, borderColor: colors.textSecondary, backgroundColor: on ? colors.accentText : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {on ? <Check size={15} color={colors.bg} strokeWidth={3} /> : null}
              </View>
            </Pressable>
          );
        }}
      />
      <View style={{ padding: 20 }}><Button title="Done" onPress={onClose} /></View>
    </BottomSheet>
  );
}
