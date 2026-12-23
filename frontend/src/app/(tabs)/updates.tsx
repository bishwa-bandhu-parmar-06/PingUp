import React, { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Animated, BackHandler, Pressable, ScrollView, View, useAnimatedValue } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Bell, BellOff, Camera, ChevronDown, ChevronUp, CircleDashed, Clock, EllipsisVertical, Eye, Lock, Pencil, Plus, Search, Sparkles } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, Fab, SearchBar, SectionLabel } from '@/components/Controls';
import { FooterNotice } from '@/components/FooterNotice';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { PopOnChange } from '@/components/Motion';
import { Screen } from '@/components/Screen';
import { BottomSheet, PopupMenu } from '@/components/Sheets';
import { firstName, getPerson } from '@/data/people';
import { myStatus } from '@/data/statuses';
import type { StatusUpdate } from '@/data/types';
import { nav } from '@/lib/nav';
import { liveStatusItems, queueAfter } from '@/lib/statusQueue';
import { nowMs } from '@/lib/time';
import type { StatusAudience } from '@/store/live';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** `next`: the rows after this one in its section, played after it (like WhatsApp). */
function StatusRow({ s, seen, muted, reaction, next, onLongPress }: { s: StatusUpdate; seen: boolean; muted?: boolean; reaction?: string; next?: string; onLongPress: () => void }) {
  return (
    <Pressable
      onPress={() => nav.push({ pathname: '/status/[id]', params: next ? { id: s.id, next } : { id: s.id } })}
      onLongPress={onLongPress}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={`${getPerson(s.personId).name}'s status, ${s.time}${muted ? ', muted' : ''}`}
      accessibilityHint="Long-press to mute or unmute"
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? colors.pressed : 'transparent' })}
    >
      <View style={{ opacity: muted ? 0.55 : 1 }}>
        <Avatar id={s.personId} size={56} ring={seen || muted ? 'seen' : 'new'} segments={s.segments} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <AppText numberOfLines={1} style={{ flexShrink: 1, fontFamily: fonts.semibold, fontSize: 16.5 }} color={muted ? colors.textSecondary : colors.text}>{getPerson(s.personId).name}</AppText>
          {muted ? <BellOff size={14} color={colors.textSecondary} accessibilityLabel="Muted" /> : null}
        </View>
        <AppText color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 14.5, marginTop: 2 }}>{s.time}</AppText>
      </View>
      {reaction ? (
        <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border }}>
          <AppText style={{ fontSize: 15 }}>{reaction}</AppText>
        </View>
      ) : null}
    </Pressable>
  );
}

/** 13 · Updates tab — My status, recent (segmented rings), viewed, and collapsed Muted updates. */
export default function Updates() {
  const { state, toggleMuteStatus, simulateStatusReaction, toast, refreshStatuses, getStatusAudience } = useApp();
  /** who my statuses go to — the footer says it (null offline / demo: a neutral line instead) */
  const [audience, setAudience] = useState<StatusAudience | null>(null);
  useFocusEffect(useCallback(() => {
    let alive = true;
    refreshStatuses();
    if (state.live) void getStatusAudience().then((a) => { if (alive && a) setAudience(a); }).catch(() => {});
    return () => { alive = false; };
  }, [refreshStatuses, getStatusAudience, state.live]));
  const mySegments = state.live ? state.myStatuses.length : myStatus.segments;
  const openMine = () => (state.live && !state.myStatuses.length ? nav.push('/new-status') : nav.push('/my-status'));
  const [mutedOpen, setMutedOpen] = useState(false);
  const [viewedOpen, setViewedOpen] = useState(true);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  // hardware Back closes the search first (only while this tab is focused)
  useFocusEffect(useCallback(() => {
    if (!searching) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSearching(false); setQ(''); return true; });
    return () => sub.remove();
  }, [searching]));
  const [menuOpen, setMenuOpen] = useState(false);
  const [target, setTarget] = useState<StatusUpdate | null>(null);
  const chevron = useAnimatedValue(0);

  const term = q.trim().toLowerCase();
  const matches = (s: StatusUpdate) => !term || getPerson(s.personId).name.toLowerCase().includes(term) || s.caption.toLowerCase().includes(term);
  const seen = (s: StatusUpdate) => s.viewed || !!state.viewedStatus[s.id];
  const isMuted = (s: StatusUpdate) => state.mutedStatus.includes(s.personId);
  // the feed is refreshed on focus, but a row whose updates all passed their 24 hours since then is
  // hidden right away (opening it would only show "no longer available")
  const now = nowMs();
  const fresh = (s: StatusUpdate) => !s.items || !!liveStatusItems(s.items, now)?.length;
  const all = state.statuses.filter(fresh);
  const visible = all.filter((s) => !isMuted(s) && matches(s));
  const recent = visible.filter((s) => !seen(s));
  const viewed = visible.filter(seen);
  const muted = all.filter((s) => isMuted(s) && matches(s));
  const ids = (l: StatusUpdate[]) => l.map((s) => s.id);
  const footer = !state.live || !audience ? 'Status updates disappear after 24 hours'
    : audience.audience === 'except' && audience.except.length ? `Shared with your contacts except ${audience.except.length} · gone after 24 hours`
    : audience.audience === 'only' && audience.only.length ? `Shared with ${audience.only.length} contact${audience.only.length === 1 ? '' : 's'} · gone after 24 hours`
    : 'Shared with your contacts · gone after 24 hours';
  const reactions = state.myViewers.filter((v) => v.reaction).length;

  const toggleMutedSection = () => {
    const next = !mutedOpen;
    setMutedOpen(next);
    Animated.spring(chevron, { toValue: next ? 1 : 0, useNativeDriver: true, speed: 20, bounciness: 4 }).start();
  };
  const longPress = (s: StatusUpdate) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setTarget(s);
  };
  const addStatus = () => (state.live ? nav.push('/new-status') : toast('Posting statuses needs the PingUp server'));
  const emptySearch = !!term && !recent.length && !viewed.length && !muted.length;

  return (
    <Screen>
      <Header
        large title="Updates"
        right={
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={Search} label="Search updates" onPress={() => { setSearching((v) => !v); setQ(''); }} />
            <IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenuOpen(true)} />
          </View>
        }
      />
      {searching ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
          <SearchBar placeholder="Search names or captions" value={q} onChangeText={setQ} autoFocus onClose={() => setSearching(false)} />
        </View>
      ) : null}
      <ScrollView contentContainerStyle={{ paddingBottom: 140, flexGrow: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        {!term ? (
          <>
            {/* "Status" + lock (status privacy), like WhatsApp */}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingRight: 12, paddingTop: 4, paddingBottom: 6 }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 21 }} accessibilityRole="header">Status</AppText>
              <IconButton icon={Lock} label="Status privacy" size={18} bg={colors.raised} onPress={() => nav.push('/status-privacy')} />
            </View>

            {/* Add status (nothing posted) · My status (tap to see yours; + adds another) */}
            <Pressable
              onPress={mySegments ? openMine : addStatus}
              accessibilityRole="button"
              accessibilityLabel={mySegments ? `My status, ${state.myViewCount} views, ${reactions} reactions` : 'Add status'}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? colors.pressed : 'transparent' })}
            >
              <View>
                <Avatar id="me" size={56} ring={mySegments ? 'new' : undefined} segments={Math.max(1, mySegments)} />
                <Pressable onPress={addStatus} hitSlop={8} accessibilityRole="button" accessibilityLabel="Add a status update"
                  style={{ position: 'absolute', right: -2, bottom: -2, width: 24, height: 24, borderRadius: 12, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', borderWidth: 2.5, borderColor: colors.bg }}>
                  <Plus size={13} color={colors.white} strokeWidth={3} />
                </Pressable>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16.5 }}>{mySegments ? 'My status' : 'Add status'}</AppText>
                <AppText color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 14.5, marginTop: 2 }}>
                  {mySegments ? `${mySegments} update${mySegments === 1 ? '' : 's'} · ${state.myViewCount} views${reactions ? ` · ${reactions} reactions` : ''}` : 'Your day in one photo'}
                </AppText>
              </View>
              {state.unseenReactions ? (
                <PopOnChange trigger={state.unseenReactions}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.accent }}>
                    <AppText style={{ fontSize: 12 }}>❤️</AppText>
                    <AppText style={{ fontFamily: fonts.semibold, fontSize: 12 }}>{state.unseenReactions} new</AppText>
                  </View>
                </PopOnChange>
              ) : null}
            </Pressable>
          </>
        ) : null}

        {emptySearch ? <EmptyState title={`No updates match “${q.trim()}”`} /> : null}
        {recent.length ? <SectionLabel>Recent updates</SectionLabel> : null}
        {recent.map((s) => <StatusRow key={s.id} s={s} seen={false} reaction={state.statusReactions[s.id]} next={queueAfter(ids(recent), s.id)} onLongPress={() => longPress(s)} />)}
        {viewed.length ? (
          <Pressable
            onPress={() => setViewedOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel="Viewed updates"
            accessibilityState={{ expanded: viewedOpen || !!term }}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 18, paddingTop: 14, paddingBottom: 6, backgroundColor: pressed ? colors.pressed : 'transparent' })}
          >
            <AppText style={{ flex: 1, fontSize: 14.5, fontFamily: fonts.medium }} color={colors.textSecondary}>Viewed updates</AppText>
            {term ? null : viewedOpen ? <ChevronUp size={20} color={colors.textSecondary} /> : <ChevronDown size={20} color={colors.textSecondary} />}
          </Pressable>
        ) : null}
        {viewedOpen || term ? viewed.map((s) => <StatusRow key={s.id} s={s} seen reaction={state.statusReactions[s.id]} next={queueAfter(ids(viewed), s.id)} onLongPress={() => longPress(s)} />) : null}
        {!term && !recent.length && !viewed.length ? <EmptyState icon={CircleDashed} title="No updates yet" sub="Status updates from your contacts show up here." style={{ paddingTop: 24 }} /> : null}

        {muted.length ? (
          <>
            <Pressable
              onPress={toggleMutedSection}
              accessibilityRole="button"
              accessibilityState={{ expanded: mutedOpen }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingVertical: 16, marginTop: 6, backgroundColor: pressed ? colors.pressed : 'transparent' })}
            >
              <BellOff size={15} color={colors.textSecondary} />
              <AppText style={{ flex: 1, fontSize: 14, fontFamily: fonts.medium }} color={colors.textSecondary}>Muted updates ({muted.length})</AppText>
              <Animated.View style={{ transform: [{ rotate: chevron.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] }) }] }}>
                <ChevronDown size={18} color={colors.textSecondary} />
              </Animated.View>
            </Pressable>
            {mutedOpen || term ? (
              <View>
                {muted.map((s) => <StatusRow key={s.id} s={s} seen={seen(s)} muted reaction={state.statusReactions[s.id]} next={queueAfter(ids(muted), s.id)} onLongPress={() => longPress(s)} />)}
                <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 20, paddingTop: 6 }}>Long-press an update to unmute it.</AppText>
              </View>
            ) : null}
          </>
        ) : null}
        <FooterNotice icon={Clock} text={footer} style={{ paddingTop: 20 }} />
      </ScrollView>

      <View style={{ position: 'absolute', right: 16, bottom: 16, alignItems: 'center', gap: 12 }}>
        <Fab small icon={Pencil} label="Text status" onPress={addStatus} />
        <Fab icon={Camera} label="Camera status" onPress={() => (state.live ? nav.push({ pathname: '/new-status', params: { source: 'camera' } }) : toast('Posting statuses needs the PingUp server'))} />
      </View>

      <PopupMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={[
          { label: 'Status privacy', icon: Lock, onPress: () => nav.push('/status-privacy') },
          { label: mutedOpen ? 'Hide muted updates' : 'Show muted updates', icon: BellOff, onPress: toggleMutedSection },
          ...(state.live ? [] : [{ label: 'Simulate a reaction', icon: Sparkles, onPress: () => simulateStatusReaction(['meera', 'ishita', 'vikram', 'tanvi'][Math.floor(Math.random() * 4)], ['😍', '🔥', '👏', '😂'][Math.floor(Math.random() * 4)]) }]),
        ]}
      />

      <BottomSheet visible={!!target} onClose={() => setTarget(null)} title={target ? `${getPerson(target.personId).name}’s updates` : undefined}>
        {target ? (
          <>
            <Pressable
              onPress={() => { const t = target; setTarget(null); nav.push({ pathname: '/status/[id]', params: { id: t.id } }); }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.pressed : 'transparent' })}
            >
              <Eye size={20} color={colors.textSecondary} />
              <AppText style={{ fontSize: 15 }}>View status</AppText>
            </Pressable>
            <Pressable
              onPress={() => { toggleMuteStatus(target.personId); setTarget(null); }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.pressed : 'transparent' })}
            >
              {state.mutedStatus.includes(target.personId) ? <Bell size={20} color={colors.accentText} /> : <BellOff size={20} color={colors.textSecondary} />}
              <View style={{ flex: 1 }}>
                <AppText style={{ fontSize: 15 }}>{state.mutedStatus.includes(target.personId) ? `Unmute ${firstName(target.personId)}` : `Mute ${firstName(target.personId)}`}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>
                  {state.mutedStatus.includes(target.personId) ? 'Their updates move back to Recent' : 'New updates won’t appear at the top. They won’t be notified.'}
                </AppText>
              </View>
            </Pressable>
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}
