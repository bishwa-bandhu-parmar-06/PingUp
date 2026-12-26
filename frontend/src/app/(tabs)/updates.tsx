import React, { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Animated, BackHandler, FlatList, Pressable, View, useAnimatedValue } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Archive, Bell, BellOff, CalendarClock, Camera, ChevronDown, ChevronUp, CircleDashed, Clock, EllipsisVertical, Eye, Lock, Pencil, Plus, Search, Sparkles } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, Fab, SearchBar, SectionLabel } from '@/components/Controls';
import { FooterNotice } from '@/components/FooterNotice';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { PopOnChange } from '@/components/Motion';
import { Screen } from '@/components/Screen';
import { statusSeen } from '@/components/screenLogic';
import { t } from '@/i18n';
import { BottomSheet, PopupMenu } from '@/components/Sheets';
import { firstName, getPerson } from '@/data/people';
import { myStatus } from '@/data/statuses';
import type { StatusUpdate } from '@/data/types';
import { nav } from '@/lib/nav';
import { liveStatusItems, queueAfter } from '@/lib/statusQueue';
import { scheduledLabel } from '@/lib/statusSchedule';
import { useScheduledStatuses } from '@/lib/statusScheduled';
import { nowMs } from '@/lib/time';
import type { StatusAudience } from '@/store/live';
import { useApp } from '@/store/AppStore';
import { colors, fonts, inkOn } from '@/theme';

/** `next`: the rows after this one in its section, played after it (like WhatsApp). */
function StatusRow({ s, seen, muted, reaction, next, onLongPress }: { s: StatusUpdate; seen: boolean; muted?: boolean; reaction?: string; next?: string; onLongPress: () => void }) {
  return (
    <Pressable
      onPress={() => nav.push({ pathname: '/status/[id]', params: next ? { id: s.id, next } : { id: s.id } })}
      onLongPress={onLongPress}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={t(muted ? 'status.rowA11yMuted' : 'status.rowA11y', { name: getPerson(s.personId).name, time: s.time })}
      accessibilityHint={t('status.rowHint')}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? colors.pressed : 'transparent' })}
    >
      <View style={{ opacity: muted ? 0.55 : 1 }}>
        <Avatar id={s.personId} size={56} ring={seen || muted ? 'seen' : 'new'} segments={s.segments} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <AppText numberOfLines={1} style={{ flexShrink: 1, fontFamily: fonts.semibold, fontSize: 16.5 }} color={muted ? colors.textSecondary : colors.text}>{getPerson(s.personId).name}</AppText>
          {muted ? <BellOff size={14} color={colors.textSecondary} accessibilityLabel={t('status.muted')} /> : null}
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

/** One line of the list. Only the lines near the screen are drawn (long lists on small phones). */
interface Line { key: string; draw: () => React.ReactElement }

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
  const scheduled = useScheduledStatuses();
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
    const isMuted = (s: StatusUpdate) => state.mutedStatus.includes(s.personId);
  // the feed is refreshed on focus, but a row whose updates all passed their 24 hours since then is
  // hidden right away (opening it would only show "no longer available")
  const now = nowMs();
  // the viewer ticks off each update on its own
  const seen = (s: StatusUpdate) => statusSeen({ ...s, items: s.items && liveStatusItems(s.items, now) }, state.viewedStatus);
  const fresh = (s: StatusUpdate) => !s.items || !!liveStatusItems(s.items, now)?.length;
  const all = state.statuses.filter(fresh);
  const visible = all.filter((s) => !isMuted(s) && matches(s));
  const recent = visible.filter((s) => !seen(s));
  const viewed = visible.filter(seen);
  const muted = all.filter((s) => isMuted(s) && matches(s));
  const ids = (l: StatusUpdate[]) => l.map((s) => s.id);
  const footer = !state.live || !audience ? t('status.footerDefault')
    : audience.audience === 'except' && audience.except.length ? t('status.footerExcept', { count: audience.except.length })
    : audience.audience === 'only' && audience.only.length ? t('status.footerOnly', { count: audience.only.length })
    : t('status.footerContacts');
  const reactions = state.live ? state.myStatuses.reduce((n, x) => n + x.reactionCount, 0) : state.myViewers.filter((v) => v.reaction).length;

  const toggleMutedSection = () => {
    const next = !mutedOpen;
    setMutedOpen(next);
    Animated.spring(chevron, { toValue: next ? 1 : 0, useNativeDriver: true, speed: 20, bounciness: 4 }).start();
  };
  const longPress = (s: StatusUpdate) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setTarget(s);
  };
  const addStatus = () => (state.live ? nav.push('/new-status') : toast(t('status.needsServer')));
  const emptySearch = !!term && !recent.length && !viewed.length && !muted.length;
  // live: reactions are kept per update, a row is a person
  const myReactionTo = (s: StatusUpdate) => state.statusReactions[s.id] ?? s.items?.map((i) => state.statusReactions[i.id]).filter(Boolean).at(-1);
  const rows = (section: StatusUpdate[], isSeen: (s: StatusUpdate) => boolean, asMuted?: boolean): Line[] => section.map((s) => ({
    key: s.id,
    draw: () => <StatusRow s={s} seen={isSeen(s)} muted={asMuted} reaction={myReactionTo(s)} next={queueAfter(ids(section), s.id)} onLongPress={() => longPress(s)} />,
  }));
  const lines: Line[] = [
    ...(emptySearch ? [{ key: '#none', draw: () => <EmptyState title={t('status.noMatch', { q: q.trim() })} /> }] : []),
    ...(recent.length ? [{ key: '#recent', draw: () => <SectionLabel>{t('status.recentUpdates')}</SectionLabel> }] : []),
    ...rows(recent, () => false),
    ...(viewed.length ? [{
      key: '#viewed',
      draw: () => (
        <Pressable
          onPress={() => setViewedOpen((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel={t('status.viewedUpdates')}
          accessibilityState={{ expanded: viewedOpen || !!term }}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 18, paddingTop: 14, paddingBottom: 6, backgroundColor: pressed ? colors.pressed : 'transparent' })}
        >
          <AppText style={{ flex: 1, fontSize: 14.5, fontFamily: fonts.medium }} color={colors.textSecondary}>{t('status.viewedUpdates')}</AppText>
          {term ? null : viewedOpen ? <ChevronUp size={20} color={colors.textSecondary} /> : <ChevronDown size={20} color={colors.textSecondary} />}
        </Pressable>
      ),
    }] : []),
    ...(viewedOpen || term ? rows(viewed, () => true) : []),
    ...(!term && !recent.length && !viewed.length ? [{ key: '#empty', draw: () => <EmptyState icon={CircleDashed} title={t('status.noUpdates')} sub={t('status.noUpdatesSub')} style={{ paddingTop: 24 }} /> }] : []),
    ...(muted.length ? [{
      key: '#muted',
      draw: () => (
        <Pressable
          onPress={toggleMutedSection}
          accessibilityRole="button"
          accessibilityState={{ expanded: mutedOpen }}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingVertical: 16, marginTop: 6, backgroundColor: pressed ? colors.pressed : 'transparent' })}
        >
          <BellOff size={15} color={colors.textSecondary} />
          <AppText style={{ flex: 1, fontSize: 14, fontFamily: fonts.medium }} color={colors.textSecondary}>{t('status.mutedUpdates', { count: muted.length })}</AppText>
          <Animated.View style={{ transform: [{ rotate: chevron.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] }) }] }}>
            <ChevronDown size={18} color={colors.textSecondary} />
          </Animated.View>
        </Pressable>
      ),
    }] : []),
    ...(muted.length && (mutedOpen || term) ? [
      ...rows(muted, seen, true),
      { key: '#hint', draw: () => <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 20, paddingTop: 6 }}>{t('status.unmuteHint')}</AppText> },
    ] : []),
  ];

  return (
    <Screen>
      <Header
        large title={t('common.updates')}
        right={
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={Search} label={t('status.searchUpdates')} onPress={() => { setSearching((v) => !v); setQ(''); }} />
            <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenuOpen(true)} />
          </View>
        }
      />
      {searching ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
          <SearchBar placeholder={t('status.searchPlaceholder')} value={q} onChangeText={setQ} autoFocus onClose={() => setSearching(false)} />
        </View>
      ) : null}
      <FlatList
        data={lines}
        keyExtractor={(l) => l.key}
        renderItem={({ item: l }) => l.draw()}
        contentContainerStyle={{ paddingBottom: 140, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListHeaderComponent={!term ? (
          <>
            {/* "Status" + lock (status privacy), like WhatsApp */}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingRight: 12, paddingTop: 4, paddingBottom: 6 }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 21 }} accessibilityRole="header">{t('status.status')}</AppText>
              <IconButton icon={Lock} label={t('status.statusPrivacy')} size={18} bg={colors.raised} onPress={() => nav.push('/status-privacy')} />
            </View>

            {/* Add status (nothing posted) · My status (tap to see yours; + adds another) */}
            <Pressable
              onPress={mySegments ? openMine : addStatus}
              accessibilityRole="button"
              accessibilityLabel={mySegments ? t('status.myStatusA11y', { views: t('status.viewsCount', { count: state.myViewCount }), reactions: t('status.reactionsCount', { count: reactions }) }) : t('status.addStatus')}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? colors.pressed : 'transparent' })}
            >
              <View>
                <Avatar id="me" size={56} ring={mySegments ? 'new' : undefined} segments={Math.max(1, mySegments)} />
                <Pressable onPress={addStatus} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('status.addStatusUpdate')}
                  style={{ position: 'absolute', right: -2, bottom: -2, width: 24, height: 24, borderRadius: 12, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', borderWidth: 2.5, borderColor: colors.bg }}>
                  <Plus size={13} color={colors.white} strokeWidth={3} />
                </Pressable>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16.5 }}>{mySegments ? t('status.myStatus') : t('status.addStatus')}</AppText>
                <AppText color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 14.5, marginTop: 2 }}>
                  {mySegments ? `${t('status.updatesCount', { count: mySegments })} · ${t('status.viewsCount', { count: state.myViewCount })}${reactions ? ` · ${t('status.reactionsCount', { count: reactions })}` : ''}` : t('status.yourDay')}
                </AppText>
              </View>
              {state.unseenReactions ? (
                <PopOnChange trigger={state.unseenReactions}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.accent }}>
                    <AppText style={{ fontSize: 12 }}>❤️</AppText>
                    <AppText style={{ fontFamily: fonts.semibold, fontSize: 12 }} color={inkOn(colors.accent)}>{t('status.newReactions', { count: state.unseenReactions })}</AppText>
                  </View>
                </PopOnChange>
              ) : null}
            </Pressable>
            {scheduled.length ? (
              <Pressable onPress={() => nav.push('/status-scheduled')} accessibilityRole="button"
                accessibilityLabel={t('status.scheduledNextA11y', { count: scheduled.length, when: scheduledLabel(scheduled[0].publishAt, nowMs()) })}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 88, paddingRight: 16, paddingVertical: 8, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
                <CalendarClock size={17} color={colors.accentText} />
                <AppText color={colors.accentText} numberOfLines={1} style={{ flex: 1, fontSize: 14, fontFamily: fonts.medium }}>
                  {scheduled.length > 1 ? t('status.moreSuffix', { label: scheduledLabel(scheduled[0].publishAt, nowMs()), count: scheduled.length - 1 }) : scheduledLabel(scheduled[0].publishAt, nowMs())}
                </AppText>
              </Pressable>
            ) : null}
          </>
        ) : undefined}
        ListFooterComponent={<FooterNotice icon={Clock} text={footer} style={{ paddingTop: 20 }} />}
      />

      <View style={{ position: 'absolute', right: 16, bottom: 16, alignItems: 'center', gap: 12 }}>
        <Fab small icon={Pencil} label={t('status.textStatus')} onPress={addStatus} />
        <Fab icon={Camera} label={t('status.cameraStatus')} onPress={() => (state.live ? nav.push({ pathname: '/new-status', params: { source: 'camera' } }) : toast(t('status.needsServer')))} />
      </View>

      <PopupMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={[
          { label: t('status.statusPrivacy'), icon: Lock, onPress: () => nav.push('/status-privacy') },
          ...(state.live ? [
            { label: t('status.statusArchive'), icon: Archive, onPress: () => nav.push('/status-archive') },
            { label: t('status.scheduledStatuses'), icon: CalendarClock, onPress: () => nav.push('/status-scheduled') },
          ] : []),
          ...(muted.length ? [{ label: mutedOpen ? t('status.hideMuted') : t('status.showMuted'), icon: BellOff, onPress: toggleMutedSection }] : []),
          ...(state.live ? [] : [{ label: t('status.simulateReaction'), icon: Sparkles, onPress: () => simulateStatusReaction(['meera', 'ishita', 'vikram', 'tanvi'][Math.floor(Math.random() * 4)], ['😍', '🔥', '👏', '😂'][Math.floor(Math.random() * 4)]) }]),
        ]}
      />

      <BottomSheet visible={!!target} onClose={() => setTarget(null)} title={target ? t('status.personUpdates', { name: getPerson(target.personId).name }) : undefined}>
        {target ? (
          <>
            <Pressable
              onPress={() => { const tg = target; setTarget(null); nav.push({ pathname: '/status/[id]', params: { id: tg.id } }); }}
              accessibilityRole="button"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.pressed : 'transparent' })}
            >
              <Eye size={20} color={colors.textSecondary} />
              <AppText style={{ fontSize: 15 }}>{t('status.viewStatus')}</AppText>
            </Pressable>
            <Pressable
              onPress={() => { toggleMuteStatus(target.personId); setTarget(null); }}
              accessibilityRole="button"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.pressed : 'transparent' })}
            >
              {state.mutedStatus.includes(target.personId) ? <Bell size={20} color={colors.accentText} /> : <BellOff size={20} color={colors.textSecondary} />}
              <View style={{ flex: 1 }}>
                <AppText style={{ fontSize: 15 }}>{t(state.mutedStatus.includes(target.personId) ? 'status.unmuteName' : 'status.muteName', { name: firstName(target.personId) })}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>
                  {state.mutedStatus.includes(target.personId) ? t('status.unmuteSub') : t('status.muteSub')}
                </AppText>
              </View>
            </Pressable>
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}
