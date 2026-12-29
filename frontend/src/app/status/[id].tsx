import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Animated, Image, Keyboard, KeyboardAvoidingView, PanResponder, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { ArrowLeft, Bell, BellOff, ChevronUp, CircleDashed, Flag, Forward, Heart, Repeat2, SendHorizontal, Volume2, VolumeX, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { useLatest } from '@/components/editor/EditCanvas';
import { Avatar } from '@/components/Avatar';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { MarineDriveScene, ParkScene } from '@/components/Illustrations';
import { FloatingEmoji, PopOnChange, PressableScale } from '@/components/Motion';
import { ReportSheet, type ReportTarget } from '@/components/ReportSheet';
import { Screen, useStatusBarStyle } from '@/components/Screen';
import { BottomSheet } from '@/components/Sheets';
import { StatusMusicLoop, StatusVideo, StatusVoice } from '@/components/status/StatusPlayback';
import { useStatusLoading } from '@/components/status/useStatusLoading';
import { StatusBackdrop, StatusWords } from '@/components/status/StatusLook';
import { StoryProgress } from '@/components/StoryProgress';
import { useAppActive } from '@/components/useAppActive';
import { firstName, getPerson } from '@/data/people';
import { t } from '@/i18n';
import { nav } from '@/lib/nav';
import { isStatusLive, liveStatusItems, parseQueue, swipeAction } from '@/lib/statusQueue';
import { LIMITS, safeId } from '@/lib/validation';
import { canForward, canRepost, editAsMyStatus, forwardStatus } from '@/lib/statusReshare';
import { nowMs } from '@/lib/time';
import { statusTime } from '@/services/api/mappers';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** How long the progress bar runs: a video / voice status for its own length (5 s otherwise). */
function timedFor(item?: { kind: string; durationSec?: number; music?: { durationSec: number } }): number {
  if (item?.music && item.kind !== 'video' && item.kind !== 'voice') return Math.round(item.music.durationSec * 1000);
  if (!item || (item.kind !== 'video' && item.kind !== 'voice')) return 5000;
  return Math.max(3000, Math.round((item.durationSec ?? 15) * 1000) + 400);
}

const STATUS_REACTIONS = ['😍', '😂', '💀', '😮', '😢', '👏', '🔥', '🙏', '💯'];
const HEART = '❤️';

/** 14 · Full-screen status viewer — progress, tap left/right, like + emoji reactions, reply, mute. */
export default function StatusViewer() {
  useStatusBarStyle('light'); // always dark: light status-bar icons while focused
  const params = useLocalSearchParams<{ id: string; next?: string }>();
  const id = safeId(params.id);
  /** the contacts after this one in the Updates section it was opened from (played next, like WhatsApp) */
  const queue = useMemo(() => parseQueue(params.next, id), [params.next, id]);
  const { state, viewStatus, reactStatus, replyStatus, toggleMuteStatus, postStatus, toast } = useApp();
  const insets = useSafeAreaInsets();
  const found = state.statuses.find((x) => x.id === id);
  // an update past its 24 hours is hidden here even before the feed is refreshed (the server would
  // refuse the view / reply anyway)
  const [openedAt] = useState(() => nowMs());
  const s = found?.items ? { ...found, items: liveStatusItems(found.items, Math.max(openedAt, nowMs())) } : found;
  const expired = !!found?.items && !s?.items?.length;
  // live: start at the first update I haven't seen yet
  const [seg, setSeg] = useState(() => Math.max(0, s?.items?.findIndex((i) => !i.viewed) ?? 0));
  /** press-and-hold (or a drag in progress) pauses and hides the chrome, like WhatsApp */
  const [holding, setHolding] = useState(false);
  const [dragY] = useState(() => new Animated.Value(0));
  const [reply, setReply] = useState('');
  const [soundOff, setSoundOff] = useState(false);
  const [typing, setTyping] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);
  const focused = useIsFocused();
  const active = useAppActive();
  const [trayOpen, setTrayOpen] = useState(false);
  const [burst, setBurst] = useState<{ key: number; emoji: string } | null>(null);
  /** ⇄ Share (only when the owner allowed sharing) */
  const [shareOpen, setShareOpen] = useState(false);
  const [report, setReport] = useState<ReportTarget | null>(null);
  const [sharing, setSharing] = useState<null | 'forward' | 'repost'>(null);

  const item = s?.items?.[seg];
  /** what views / reactions / replies refer to: the current update (live) or the person's row (demo) */
  const key = item?.id ?? s?.id;
  const [mediaLoading, onMediaLoading] = useStatusLoading(key, !!item?.mediaUrl && item.kind !== 'text');
  const [songLoading, onSongLoading] = useStatusLoading(key, !!item?.music, 8_000);
  // a half-written reply belongs to the update it was written under, never to the next one
  const [replyKey, setReplyKey] = useState(key);
  if (replyKey !== key) {
    setReplyKey(key);
    setReply('');
  }
  const itemLive = !item || isStatusLive(item.at, nowMs());
  useEffect(() => { if (key && itemLive) viewStatus(key); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  /** the next contact in the queue that still has something to show, else close */
  const nextPerson = () => {
    const target = queue.find((q) => state.statuses.some((x) => x.id === q && (!x.items || liveStatusItems(x.items, nowMs())?.length)));
    if (!target) return nav.back();
    const rest = queue.slice(queue.indexOf(target) + 1).join(',');
    router.replace({ pathname: '/status/[id]', params: rest ? { id: target, next: rest } : { id: target } });
  };
  // the gesture handlers (made once) read the latest state / navigation
  const typingNow = useLatest(typing);
  const actionsNow = useLatest<Record<'close' | 'next' | 'prev', () => void>>({ close: () => nav.back(), next: nextPerson, prev: () => setSeg((x) => Math.max(0, x - 1)) });
  // swipe down closes, swipe left plays the next contact, swipe right goes back one update. Taps on the
  // buttons and the left / right zones keep working: we only take over once the finger clearly travels.
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_e, g) => !typingNow() && ((g.dy > 14 && g.dy > Math.abs(g.dx) * 1.2) || (Math.abs(g.dx) > 24 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5)),
    onPanResponderGrant: () => setHolding(true),
    onPanResponderMove: (_e, g) => { if (g.dy > 0 && g.dy > Math.abs(g.dx)) dragY.setValue(g.dy); },
    onPanResponderRelease: (_e, g) => {
      setHolding(false);
      const a = swipeAction(g.dx, g.dy);
      Animated.spring(dragY, { toValue: 0, useNativeDriver: true, speed: 24, bounciness: 0 }).start();
      if (a) actionsNow()[a]();
    },
    onPanResponderTerminate: () => {
      setHolding(false);
      Animated.spring(dragY, { toValue: 0, useNativeDriver: true }).start();
    },
  }), [typingNow, actionsNow, dragY]);

  if (!s || expired) {
    return (
      <Screen>
        <Header title={t('status.status')} />
        <EmptyState title={t('status.noLongerAvailable')} sub={t('status.disappearSub')} />
      </Screen>
    );
  }

  const p = getPerson(s.personId);
  const statusKey = key ?? s.id;
  const segments = s.items?.length ?? s.segments;
  const myReaction = state.statusReactions[statusKey];
  const liked = myReaction === HEART;
  const muted = state.mutedStatus.includes(s.personId);
  const next = () => (seg < segments - 1 ? setSeg(seg + 1) : nextPerson());
  const scene = item ? (item.kind === 'text' ? 'text' : 'media') : s.scene;
  const caption = item ? (item.kind === 'text' ? item.text : item.caption) ?? '' : s.caption;
  const time = item ? statusTime(item.at, nowMs()) : s.time;
  const prev = () => setSeg(Math.max(0, seg - 1));

  const react = (emoji: string) => {
    const removing = myReaction === emoji;
    Haptics.impactAsync(removing ? Haptics.ImpactFeedbackStyle.Light : Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    reactStatus(statusKey, removing ? null : emoji);
    setTrayOpen(false);
    if (!removing) {
      setBurst({ key: Date.now(), emoji });
      toast(t('status.reactionSent', { emoji, name: firstName(s.personId) }));
    }
  };
  // another screen on top (Send to…, the editor) or the app in the background pauses it too
  const held = typing || !!reply.trim() || sendingReply || trayOpen || shareOpen || !!sharing || !!report || holding || !focused || !active;
  // while typing, a tap on the picture only closes the keyboard
  const tap = (go: () => void) => () => (typing ? Keyboard.dismiss() : go());
  const shareable = !!item && (canForward(item) || canRepost(item));
  const doShare = async (how: 'forward' | 'repost') => {
    if (!item || sharing) return;
    setSharing(how);
    try {
      if (how === 'repost' && item.kind === 'text') {
        const ok = await postStatus({ kind: 'text', text: item.text ?? '', background: item.background ?? '#5B3FD9', font: item.font, style: item.style });
        if (ok) toast(t('status.addedToStatus'));
      } else {
        const ok = how === 'forward' ? await forwardStatus(item) : await editAsMyStatus(item);
        if (!ok) toast(t('status.couldntGet'));
      }
    } finally {
      setSharing(null);
      setShareOpen(false);
    }
  };
  /** Google Play UGC policy / IT Rules: anything someone else posts can be reported where it's shown */
  const openReport = () => setReport({
    type: 'user', userId: s.personId, name: firstName(s.personId), statusId: statusKey,
    messages: [{ id: statusKey, chatId: '', senderId: s.personId, kind: item?.kind ?? 'text', text: caption, createdAt: item?.at ?? nowMs() }],
  });
  const sendReply = async () => {
    if (sendingReply || !reply.trim()) return;
    if (!itemLive) return toast(t('status.noLongerAvailable'));
    setSendingReply(true);
    // (a failed reply says so itself; the text stays for another try)
    const ok = await Promise.resolve(replyStatus(statusKey, reply)).catch(() => false);
    setSendingReply(false);
    if (!ok) return;
    toast(t('status.replySent', { name: firstName(s.personId) }));
    setReply('');
  };

  return (
    <Animated.View {...pan.panHandlers} style={{ flex: 1, backgroundColor: '#000', transform: [{ translateY: dragY }], opacity: dragY.interpolate({ inputRange: [0, 400], outputRange: [1, 0.6], extrapolate: 'clamp' }) }}>
      {item?.kind === 'video' && item.mediaUrl ? (
        <StatusVideo key={statusKey} onLoading={onMediaLoading} uri={item.mediaUrl} paused={held} muted={soundOff} label={caption ? t('status.videoCaption', { caption }) : t('status.videoStatus')} overlayUrl={item.overlayUrl} />
      ) : item?.kind === 'voice' && item.mediaUrl ? (
        <StatusVoice key={statusKey} onLoading={onMediaLoading} uri={item.mediaUrl} personId={s.personId} durationSec={item.durationSec ?? 10} background={item.background} paused={held} muted={soundOff} seed={item.id} />
      ) : scene === 'media' && item?.mediaUrl ? (
        <>
          <Image key={statusKey} source={{ uri: item.mediaUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityLabel={caption ? t('status.photoCaption', { caption }) : t('status.photoStatus')}
            onLoad={() => onMediaLoading(false)} onError={() => onMediaLoading(false)} />
        </>
      ) : item?.kind === 'text' && (item.background || item.style?.gradient) ? (
        <StatusBackdrop background={item.background} style={item.style} />
      ) : scene === 'marine-drive' ? <MarineDriveScene /> : scene === 'park' ? (
        <View style={StyleSheet.absoluteFill}><ParkScene width="100%" height="100%" radius={0} /></View>
      ) : (
        <LinearGradient colors={[p.gradient[0], p.gradient[1], '#0F0F12']} style={StyleSheet.absoluteFill} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} />
      )}
      {mediaLoading ? <ActivityIndicator color="#fff" size="large" style={StyleSheet.absoluteFill} /> : null}
      {item?.music ? <StatusMusicLoop key={item.id} onLoading={onSongLoading} music={item.music} paused={held || mediaLoading} muted={soundOff} /> : null}
      <LinearGradient colors={['rgba(0,0,0,0.55)', 'transparent']} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 170 }} />
      <LinearGradient colors={['transparent', 'rgba(0,0,0,0.85)']} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 320 }} />

      {/* tap zones */}
      <View style={[StyleSheet.absoluteFill, { flexDirection: 'row' }]}>
        {/* tap = previous / next; press and hold = pause */}
        <Pressable accessibilityRole="button" style={{ flex: 1 }} onPress={tap(prev)} onLongPress={() => setHolding(true)} onPressOut={() => setHolding(false)} delayLongPress={220} accessibilityLabel={t('status.prevUpdate')} accessibilityHint={t('status.holdToPause')} />
        <Pressable accessibilityRole="button" style={{ flex: 2 }} onPress={tap(next)} onLongPress={() => setHolding(true)} onPressOut={() => setHolding(false)} delayLongPress={220} accessibilityLabel={t('status.nextUpdate')} accessibilityHint={t('status.nextHint')} />
      </View>

      <View pointerEvents={holding ? 'none' : 'box-none'} style={{ paddingTop: insets.top + 8, paddingHorizontal: 10, opacity: holding ? 0 : 1 }}>
        <StoryProgress key={statusKey} count={segments} index={seg} duration={timedFor(item)} paused={held || mediaLoading || songLoading} onDone={next} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }}>
          <IconButton icon={ArrowLeft} label={t('common.back')} color="#fff" onPress={() => nav.back()} />
          <Avatar id={s.personId} size={38} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 15, flexShrink: 1 }} color="#fff" numberOfLines={1}>{p.name}</AppText>
              {muted ? <BellOff size={13} color="rgba(255,255,255,0.75)" accessibilityLabel={t('status.muted')} /> : null}
            </View>
            <AppText variant="caption" color="rgba(255,255,255,0.7)" numberOfLines={1}>{time}</AppText>
          </View>
          {shareable ? <IconButton icon={Repeat2} label={t('status.shareThis')} color="#fff" onPress={() => setShareOpen(true)} /> : null}
          <IconButton icon={muted ? Bell : BellOff} label={t(muted ? 'status.unmuteName' : 'status.muteName', { name: p.name })} color="#fff" onPress={() => toggleMuteStatus(s.personId)} />
          <IconButton icon={soundOff ? VolumeX : Volume2} label={soundOff ? t('status.unmuteSound') : t('status.muteSound')} color="#fff" onPress={() => setSoundOff((m) => !m)} />
          <IconButton icon={Flag} label={t('status.reportThis')} color="#fff" onPress={openReport} />
          <IconButton icon={X} label={t('common.close')} color="#fff" onPress={() => nav.back()} />
        </View>
      </View>

      {item?.music ? (
        <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginLeft: 58, marginTop: 4, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.4)', maxWidth: '75%' }}>
          <AppText style={{ fontSize: 12 }} color="#fff">♪</AppText>
          <AppText numberOfLines={1} style={{ fontFamily: fonts.medium, fontSize: 12.5, flexShrink: 1 }} color="#fff">{[item.music.title, item.music.artist].filter(Boolean).join(' · ')}</AppText>
        </View>
      ) : null}
      {item?.mentionedMe || item?.closeFriends ? (
        <View pointerEvents="none" style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: 10 }}>
          {item.mentionedMe ? (
            <View style={{ paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.45)' }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 13 }} color="#fff">{t('status.mentionedYou')}</AppText>
            </View>
          ) : null}
          {item.closeFriends ? (
            <View style={{ paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.45)' }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 13 }} color="#fff">{t('status.closeFriendsBadge')}</AppText>
            </View>
          ) : null}
        </View>
      ) : null}
      {/* the space between the header and the reply bar; a text status sits in the middle of it */}
      <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 28, overflow: 'hidden' }} pointerEvents="none">
        {scene === 'text' ? <StatusWords text={caption} font={item?.font} style={item?.style} /> : null}
      </View>
      {scene === 'text' ? null : (
        <View pointerEvents="none" style={{ alignItems: 'center', paddingHorizontal: 32, paddingBottom: 14 }}>
          {caption ? <AppText style={{ fontFamily: fonts.medium, fontSize: caption.length > 200 ? 14 : 17, textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 8 }} color="#fff">{caption}</AppText> : null}
          {s.place ? <AppText variant="caption" color="rgba(255,255,255,0.7)">{s.place}</AppText> : null}
        </View>
      )}

      {burst ? <FloatingEmoji key={burst.key} emoji={burst.emoji} onDone={() => setBurst(null)} /> : null}
      <ReportSheet target={report} onClose={() => setReport(null)} />
      <BottomSheet visible={shareOpen} onClose={() => (sharing ? undefined : setShareOpen(false))} title={t('status.shareStatus')}>
        <AppText color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingBottom: 8, fontSize: 14 }}>{t('status.allowedSharing', { name: firstName(s.personId) })}</AppText>
        {item && canForward(item) ? (
          <Pressable onPress={() => void doShare('forward')} disabled={!!sharing} accessibilityRole="button"
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.raised : 'transparent' })}>
            <Forward size={22} color={colors.text} />
            <View style={{ flex: 1 }}>
              <AppText style={{ fontSize: 16 }}>{t('common.forward')}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{t('status.sendInChats')}</AppText>
            </View>
            {sharing === 'forward' ? <ActivityIndicator color={colors.accentText} /> : null}
          </Pressable>
        ) : null}
        {item && canRepost(item) ? (
          <Pressable onPress={() => void doShare('repost')} disabled={!!sharing} accessibilityRole="button"
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.raised : 'transparent' })}>
            <CircleDashed size={22} color={colors.text} />
            <View style={{ flex: 1 }}>
              <AppText style={{ fontSize: 16 }}>{t('status.addToMyStatus')}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{item.kind === 'text' ? t('status.postSameWords') : t('status.opensEditor')}</AppText>
            </View>
            {sharing === 'repost' ? <ActivityIndicator color={colors.accentText} /> : null}
          </Pressable>
        ) : null}
        {item?.kind === 'video' && item.overlayUrl ? (
          <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 20, paddingTop: 6 }}>{t('status.stickersNotIncluded')}</AppText>
        ) : null}
      </BottomSheet>

      <KeyboardAvoidingView behavior="padding">
        {myReaction ? (
          <View style={{ alignItems: 'center', paddingBottom: 8 }}>
            <PopOnChange trigger={myReaction}>
              <Pressable
                onPress={() => react(myReaction)}
                accessibilityRole="button"
                accessibilityLabel={t('status.youReactedA11y', { emoji: myReaction })}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.45)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)' }}
              >
                <AppText style={{ fontSize: 16 }}>{myReaction}</AppText>
                <AppText variant="caption" color="#fff">{t('status.youReacted')}</AppText>
              </Pressable>
            </PopOnChange>
          </View>
        ) : null}

        {trayOpen ? (
          <View style={{ flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 4, marginHorizontal: 16, marginBottom: 10, padding: 8, borderRadius: 24, backgroundColor: 'rgba(15,15,18,0.82)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' }}>
            {STATUS_REACTIONS.map((e) => (
              <PressableScale key={e} onPress={() => react(e)} scaleTo={0.8} accessibilityLabel={t(myReaction === e ? 'status.removeReaction' : 'status.reactWith', { emoji: e })} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: myReaction === e ? 'rgba(224,87,127,0.3)' : 'transparent' }}>
                <AppText style={{ fontSize: 28, lineHeight: 34 }}>{e}</AppText>
              </PressableScale>
            ))}
          </View>
        ) : null}

        <Pressable onPress={() => setTrayOpen((o) => !o)} accessibilityRole="button" accessibilityLabel={trayOpen ? t('status.hideReactions') : t('status.showReactions')} style={{ alignItems: 'center', paddingBottom: 4 }} hitSlop={10}>
          <View style={{ transform: [{ rotate: trayOpen ? '180deg' : '0deg' }] }}>
            <ChevronUp size={20} color="rgba(255,255,255,0.85)" />
          </View>
        </Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: insets.bottom + 12 }}>
          <View style={{ flex: 1, height: 50, borderRadius: 25, borderWidth: 1, borderColor: 'rgba(255,255,255,0.4)', backgroundColor: 'rgba(0,0,0,0.3)', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 8 }}>
            <TextInput
              value={reply}
              onChangeText={setReply}
              onFocus={() => { setTyping(true); setTrayOpen(false); }}
              onBlur={() => setTyping(false)}
              onSubmitEditing={() => void sendReply()}
              editable={!sendingReply}
              returnKeyType="send"
              maxLength={LIMITS.statusReply.max}
              placeholder={t('status.replyTo', { name: firstName(s.personId) })}
              placeholderTextColor="rgba(255,255,255,0.7)"
              selectionColor={colors.accentText}
              accessibilityLabel={t('status.replyToA11y', { name: p.name })}
              style={{ flex: 1, color: '#fff', fontFamily: fonts.regular, fontSize: 15 }}
            />
          </View>
          {reply.trim() ? (
            <PressableScale onPress={() => void sendReply()} accessibilityLabel={t('status.sendReply')} style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
              {sendingReply ? <ActivityIndicator color="#fff" /> : <SendHorizontal size={21} color="#fff" />}
            </PressableScale>
          ) : (
            <PressableScale
              onPress={() => react(HEART)}
              scaleTo={0.8}
              accessibilityRole="button"
              accessibilityState={{ selected: liked }}
              accessibilityLabel={liked ? t('status.unlike') : t('status.like')}
              style={{ width: 50, height: 50, borderRadius: 25, borderWidth: 1, borderColor: liked ? colors.danger : 'rgba(255,255,255,0.4)', backgroundColor: liked ? 'rgba(244,63,94,0.18)' : 'rgba(0,0,0,0.3)', alignItems: 'center', justifyContent: 'center' }}
            >
              <PopOnChange trigger={liked} peak={1.45}>
                <Heart size={23} color={liked ? colors.danger : '#fff'} fill={liked ? colors.danger : 'none'} />
              </PopOnChange>
            </PressableScale>
          )}
        </View>
      </KeyboardAvoidingView>
    </Animated.View>
  );
}
