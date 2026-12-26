import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Archive, ArrowLeft, CalendarClock, Eye, Forward, Heart, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Chip } from '@/components/Controls';
import { IconButton } from '@/components/IconButton';
import { EnterView, PopOnChange } from '@/components/Motion';
import { ConfirmDialog } from '@/components/Sheets';
import { StoryProgress } from '@/components/StoryProgress';
import { statusTextStyle } from '@/components/screenLogic';
import { useStatusLoading } from '@/components/status/useStatusLoading';
import { StatusBackdrop, StatusWords } from '@/components/status/StatusLook';
import { statusArchive } from '@/lib/statusArchiveStore';
import { scheduledLabel } from '@/lib/statusSchedule';
import { useScheduledStatuses } from '@/lib/statusScheduled';
import { useAppActive } from '@/components/useAppActive';
import { getPerson } from '@/data/people';
import { t } from '@/i18n';
import { myStatus } from '@/data/statuses';
import { nav } from '@/lib/nav';
import { forwardStatus } from '@/lib/statusReshare';
import { nowMs } from '@/lib/time';
import { statusTime } from '@/services/api/mappers';
import { StatusMusicLoop, StatusVideo, StatusVoice } from '@/components/status/StatusPlayback';
import { useApp } from '@/store/AppStore';
import { colors, fonts, radii } from '@/theme';
import { useStatusBarStyle } from '@/components/Screen';

/** 15 · My status + who viewed it and who reacted with which emoji. */
export default function MyStatus() {
  useStatusBarStyle('light'); // always dark: light status-bar icons while focused
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { state, toast, seenStatusReactions, openChatWith, loadViewers, deleteStatus } = useApp();
  const [seg, setSeg] = useState(0);
  const scheduled = useScheduledStatuses();
  const liveItems = state.live ? state.myStatuses : null;
  const item = liveItems?.[Math.min(seg, liveItems.length - 1)];
  const segments = liveItems ? liveItems.length : myStatus.segments;
  // live: who viewed / reacted to the update on screen (again when its counts change)
  useEffect(() => { if (item) loadViewers(item.id); }, [item?.id, item?.viewCount, item?.reactionCount]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (liveItems && !liveItems.length) nav.back(); }, [liveItems]);
  const [sheetOpen, setSheetOpen] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const [mediaLoading, onMediaLoading] = useStatusLoading(item?.id, !!item?.mediaUrl && item.kind !== 'text');
  const [songLoading, onSongLoading] = useStatusLoading(item?.id, !!item?.music, 8_000);
  const focused = useIsFocused();
  const active = useAppActive();
  const held = sheetOpen || confirmDelete || forwarding || !focused || !active;
  const next = () => (seg < segments - 1 ? setSeg(seg + 1) : nav.back());
  const prev = () => setSeg(Math.max(0, seg - 1));
  const removeCurrent = async () => {
    setConfirmDelete(false);
    if (!item) {
      toast(t('status.statusDeleted'));
      return nav.back();
    }
    setSeg(0);
    // (deleting the last one closes the screen in the effect above; a failure says so itself)
    const ok: unknown = await Promise.resolve(deleteStatus(item.id)).catch(() => false);
    if (ok === false) return;
    toast(t('status.statusDeleted'));
    if (item.clientId) void statusArchive.remove(item.clientId).catch(() => undefined);
  };
  /** my own photo / video → Send to… (copied to the phone first) */
  const forwardable = !!item?.mediaUrl && (item.kind === 'image' || item.kind === 'video');
  const forward = async () => {
    if (!item || forwarding) return;
    setForwarding(true);
    try {
      if (!(await forwardStatus({ ...item, viewed: true }))) toast(t('status.couldntGet'));
    } finally {
      setForwarding(false);
    }
  };
  const [onlyReactions, setOnlyReactions] = useState(false);
  // remember how many were "new" when we opened, to highlight them, then clear the badge
  const [newCount] = useState(state.unseenReactions);
  useEffect(() => { seenStatusReactions(); }, [seenStatusReactions]);

  const words = item ? item.text ?? item.caption ?? '' : myStatus.text;
  const viewers = !item || state.myViewersOf === item.id ? state.myViewers : [];
  const reactions = viewers.filter((v) => v.reaction);
  const list = onlyReactions ? reactions : viewers;
  const summary = Object.entries(reactions.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v.reaction!]: (acc[v.reaction!] ?? 0) + 1 }), {}))
    .sort((a, b) => b[1] - a[1]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LinearGradient colors={['#A6264C', '#5C162B', '#1F0A12']} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
      {item?.kind === 'text' ? <StatusBackdrop background={item.background} style={item.style} /> : null}
      {/* viewers open: a tap anywhere hides them. Hidden: tap left / right steps through my updates
          (like someone else's status); the 👁 pill at the bottom brings the viewers back. */}
      {sheetOpen ? (
        <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={() => setSheetOpen(false)} accessibilityLabel={t('status.hideViewers')} />
      ) : (
        <View style={[StyleSheet.absoluteFill, { flexDirection: 'row' }]}>
          <Pressable accessibilityRole="button" style={{ flex: 1 }} onPress={prev} accessibilityLabel={t('status.prevUpdate')} />
          <Pressable accessibilityRole="button" style={{ flex: 2 }} onPress={next} accessibilityLabel={t('status.nextUpdate')} />
        </View>
      )}
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 10 }}>
        <StoryProgress key={item?.id} count={Math.max(1, segments)} index={seg} duration={item && (item.kind === 'video' || item.kind === 'voice') ? Math.max(3000, Math.round((item.durationSec ?? 15) * 1000) + 400) : item?.music ? Math.round(item.music.durationSec * 1000) : undefined} paused={held || mediaLoading || songLoading} onDone={next} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }}>
          <IconButton icon={ArrowLeft} label={t('common.back')} color="#fff" onPress={() => nav.back()} />
          <Avatar id="me" size={38} />
          <View style={{ flex: 1 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }} color="#fff">{t('status.myStatus')}</AppText>
            <AppText variant="caption" color="rgba(255,255,255,0.7)">{item ? statusTime(item.at, nowMs()) : myStatus.time}</AppText>
          </View>
          {forwardable ? <IconButton icon={Forward} label={t('common.forward')} color="#fff" onPress={() => void forward()} /> : null}
          {state.live ? <IconButton icon={Archive} label={t('status.statusArchive')} color="#fff" onPress={() => nav.push('/status-archive')} /> : null}
        </View>
        {scheduled.length ? (
          <Pressable onPress={() => nav.push('/status-scheduled')} accessibilityRole="button"
            accessibilityLabel={scheduled.length > 1 ? t('status.scheduledMoreManageA11y', { label: scheduledLabel(scheduled[0].publishAt, nowMs()), count: scheduled.length - 1 }) : t('status.scheduledManageA11y', { label: scheduledLabel(scheduled[0].publishAt, nowMs()) })}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginLeft: 50, marginTop: 6, minHeight: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: pressed ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.4)' })}>
            <CalendarClock size={15} color="#fff" />
            <AppText color="#fff" style={{ fontFamily: fonts.medium, fontSize: 13 }}>{scheduledLabel(scheduled[0].publishAt, nowMs())}{scheduled.length > 1 ? ` +${scheduled.length - 1}` : ''}</AppText>
          </Pressable>
        ) : null}
      </View>
      {item?.music ? <StatusMusicLoop key={item.id} onLoading={onSongLoading} music={item.music} paused={held || mediaLoading} /> : null}
      {item?.kind === 'video' && item.mediaUrl ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { top: 90 }]}><StatusVideo key={item.id} onLoading={onMediaLoading} uri={item.mediaUrl} paused={held} label={t('status.myVideoStatus')} overlayUrl={item.overlayUrl} /></View>
      ) : item?.kind === 'voice' && item.mediaUrl ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { top: 90 }]}><StatusVoice key={item.id} onLoading={onMediaLoading} uri={item.mediaUrl} personId="me" durationSec={item.durationSec ?? 10} background={item.background} paused={held} seed={item.id} /></View>
      ) : item?.mediaUrl ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { top: 90 }]}><Image key={item.id} source={{ uri: item.mediaUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityLabel={t('status.myPhotoStatus')} onLoad={() => onMediaLoading(false)} onError={() => onMediaLoading(false)} /></View>
      ) : null}
      {mediaLoading ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { justifyContent: 'center' }]}><ActivityIndicator color="#fff" size="large" /></View> : null}
      <View pointerEvents="none" style={{ flex: 1, overflow: 'hidden', justifyContent: item?.mediaUrl ? 'flex-end' : 'center', paddingHorizontal: 28, paddingBottom: sheetOpen ? Math.min(300, height * 0.4) : insets.bottom + 76 }}>
        {item?.kind === 'text' ? <StatusWords text={words} font={item.font} style={item.style} />
          : <AppText variant="h1" color="#fff" style={[{ textAlign: 'center' }, item?.mediaUrl ? { fontSize: 18, lineHeight: 24 } : statusTextStyle(words)]}>{words}</AppText>}
        {!item ? <AppText color="rgba(255,255,255,0.7)" style={{ textAlign: 'center', marginTop: 10, fontSize: 16 }}>{myStatus.sub}</AppText> : null}
      </View>

      {sheetOpen ? (
        <EnterView from={60} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '62%', backgroundColor: colors.surface, borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet, borderTopWidth: 1, borderColor: colors.border, paddingBottom: insets.bottom + 8 }}>
          <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong, alignSelf: 'center', marginTop: 10 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Eye size={18} color={colors.accentText} />
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{item ? item.viewCount : state.myViewCount}</AppText>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Heart size={17} color={colors.danger} fill={colors.danger} />
                <PopOnChange trigger={reactions.length}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{reactions.length}</AppText>
                </PopOnChange>
              </View>
              <View style={{ flexDirection: 'row' }}>
                {summary.slice(0, 4).map(([e, n]) => (
                  <AppText key={e} style={{ fontSize: 14 }}>{e}{n > 1 ? <AppText variant="caption" color={colors.textSecondary}>{n} </AppText> : ' '}</AppText>
                ))}
              </View>
            </View>
            <IconButton icon={Trash2} label={t('status.deleteStatus')} size={18} color={colors.textSecondary} onPress={() => setConfirmDelete(true)} />
          </View>
          <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4 }}>
            <Chip label={t('status.viewedBy', { count: item ? item.viewCount : state.myViewCount })} active={!onlyReactions} onPress={() => setOnlyReactions(false)} />
            <Chip label={t('status.reactionsChip', { count: reactions.length })} active={onlyReactions} onPress={() => setOnlyReactions(true)} />
          </View>
          <ScrollView>
            {list.map((v, i) => {
              const fresh = i < newCount && !!v.reaction;
              return (
                <Pressable
                  key={v.personId}
                  onPress={() => void openChatWith(v.personId).then((id) => { if (id) nav.push({ pathname: '/chat/[id]', params: { id } }); })}
                  accessibilityRole="button"
                  accessibilityLabel={v.reaction ? t('status.viewerReactedA11y', { name: getPerson(v.personId).name, time: v.time, emoji: v.reaction }) : `${getPerson(v.personId).name}, ${v.time}`}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 8, backgroundColor: pressed ? 'rgba(255,255,255,0.04)' : fresh ? 'rgba(224,87,127,0.08)' : 'transparent' })}
                >
                  <Avatar id={v.personId} size={42} bg={colors.surface} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AppText style={{ fontFamily: fonts.medium, fontSize: 15 }} numberOfLines={1}>{getPerson(v.personId).name}</AppText>
                    <AppText variant="caption" color={fresh ? colors.accentText : colors.textSecondary}>{fresh ? t('status.newReacted', { time: v.time.toLowerCase() }) : t(v.reaction ? 'status.reactedAt' : 'status.viewedAt', { time: v.time })}</AppText>
                  </View>
                  {v.reaction ? (
                    <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: colors.raised, borderWidth: 1, borderColor: fresh ? colors.accentText : colors.border, alignItems: 'center', justifyContent: 'center' }}>
                      <AppText style={{ fontSize: 20, lineHeight: 26 }}>{v.reaction}</AppText>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
            {!list.length ? <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', padding: 24 }}>{onlyReactions ? t('status.noReactions') : t('status.noViews')}</AppText> : null}
          </ScrollView>
        </EnterView>
      ) : (
        <Pressable onPress={() => setSheetOpen(true)} accessibilityRole="button" accessibilityLabel={t('status.showViewersA11y', { count: item ? item.viewCount : state.myViewCount })}
          style={{ position: 'absolute', alignSelf: 'center', bottom: insets.bottom + 18, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 16, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.45)' }}>
          <Eye size={18} color="#fff" />
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }} color="#fff">{item ? item.viewCount : state.myViewCount}</AppText>
        </Pressable>
      )}
      <ConfirmDialog visible={confirmDelete} title={t('status.deleteTitle')} message={t('status.deleteMsg')}
        confirmLabel={t('common.delete')} onConfirm={() => void removeCurrent()} onCancel={() => setConfirmDelete(false)} />
    </View>
  );
}
