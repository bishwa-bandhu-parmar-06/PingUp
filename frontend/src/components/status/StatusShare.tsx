import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useLatest } from '@/components/editor/EditCanvas';
import Animated, { FadeInDown, FadeOut } from 'react-native-reanimated';
import { ChevronRight, CircleDashed, Clock, Info, Repeat2, SendHorizontal, User, UserCheck, UserX, X, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { PressableScale } from '@/components/Motion';
import { BottomSheet } from '@/components/Sheets';
import { ScheduleSheet } from '@/components/status/ScheduleSheet';
import { scheduleProblem, scheduleWhen } from '@/lib/statusSchedule';
import { nowMs } from '@/lib/time';
import { getPerson } from '@/data/people';
import { t } from '@/i18n';
import type { UserId } from '@/data/types';
import { nav } from '@/lib/nav';
import { getCatalog } from '@/lib/storage/expo';
import { statusMentions, useStatusMentions } from '@/lib/statusMentions';
import { useContacts } from '@/lib/useContacts';
import { useApp } from '@/store/AppStore';
import type { StatusAudience } from '@/store/live';
import { colors, fonts } from '@/theme';

export type ShareAudience = 'contacts' | 'close_friends';
const BAR = 'rgba(0,0,0,0.35)';

/** Audience pill in the bottom bar ("Status (Contacts)" / "💜 Close friends"). */
function AudiencePill({ on, label, lead, onPress, onLongPress, hint }: { on: boolean; label: string; lead: React.ReactNode; onPress: () => void; onLongPress?: () => void; hint?: string }) {
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={label} accessibilityHint={hint}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, height: 46, paddingHorizontal: 14, borderRadius: 23, borderWidth: 1.5,
        borderColor: on ? '#fff' : 'rgba(255,255,255,0.18)', backgroundColor: pressed ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0.38)' })}>
      {lead}
      <AppText color="#fff" style={{ fontFamily: on ? fonts.semibold : fonts.medium, fontSize: 14.5 }} numberOfLines={1}>{label}</AppText>
    </Pressable>
  );
}

/** "Allow sharing" is remembered on this phone for the next status. */
const ALLOW_SHARE_KEY = 'status.allowShare';
let allowShareSaved: boolean | null = null;
export const ALLOW_SHARE_ON = () => t('status.allowShareOn');
export const ALLOW_SHARE_OFF = () => t('status.allowShareOff');

/** Who sees a status being composed and who's mentioned, shared by the status composer and the photo editor. */
export function useStatusShare() {
  const { getCloseFriends, getStatusAudience, setStatusAudience, toast } = useApp();
  const { book } = useContacts();
  const [audience, setAudience] = useState<ShareAudience>('contacts');
  const [closeFriends, setCloseFriends] = useState<UserId[] | null>(null);
  /** my status privacy (account setting) */
  const [privacy, setPrivacy] = useState<StatusAudience | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  /** ⇄ Allow sharing: viewers may forward / re-post it */
  const [allowShare, setAllowShareState] = useState(allowShareSaved ?? false);
  const [shareNotice, setShareNotice] = useState(false);
  useEffect(() => {
    if (allowShareSaved !== null) return;
    let live = true;
    void getCatalog().getPref(ALLOW_SHARE_KEY).then((v) => {
      allowShareSaved = v === '1';
      if (live) setAllowShareState(allowShareSaved);
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const toggleAllowShare = () => {
    const next = !allowShare;
    allowShareSaved = next;
    setAllowShareState(next);
    setShareNotice(true);
    toast(next ? t('status.shareOnToast') : t('status.shareOffToast'));
    void getCatalog().setPref(ALLOW_SHARE_KEY, next ? '1' : '0').catch(() => undefined);
  };
  const mentions = useStatusMentions();
  /** post later: the server keeps it until then */
  const [scheduleAt, setScheduleAt] = useState<number | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);

  // close friends + privacy: loaded on open, and again when coming back from editing a list
  const latest = useLatest({ getCloseFriends, getStatusAudience });
  useFocusEffect(useCallback(() => {
    let live = true;
    void latest().getCloseFriends().then((ids) => { if (live && ids) setCloseFriends(ids); }).catch(() => {});
    void latest().getStatusAudience().then((a) => { if (live && a) setPrivacy(a); }).catch(() => {});
    return () => { live = false; };
  }, [latest]));

  const savedName = useMemo(() => new Map((book?.onPingUp ?? []).map((r) => [r.user.id, r.contactName.trim() || r.user.name])), [book]);
  const nameOf = useCallback((id: UserId) => savedName.get(id) ?? getPerson(id).name, [savedName]);
  const cfSet = useMemo(() => new Set(closeFriends ?? []), [closeFriends]);

  const pickAudience = (a: ShareAudience) => {
    if (a === 'close_friends') {
      if (audience === 'close_friends' || !closeFriends?.length) return nav.push('/close-friends'); // pick (or edit) the list
      const dropped = mentions.filter((id) => !cfSet.has(id));
      if (dropped.length) {
        statusMentions.set(mentions.filter((id) => cfSet.has(id)));
        toast(dropped.length === 1 ? t('status.droppedCFOne', { name: nameOf(dropped[0]) }) : t('status.droppedCFMany', { count: dropped.length }));
      }
    }
    setAudience(a);
  };
  /** the sheet would stay on top of the picker */
  const editAudience = (kind: 'except' | 'only') => { setSheetOpen(false); nav.push({ pathname: '/status-audience', params: { kind } }); };
  const choosePrivacy = async (a: StatusAudience['audience']) => {
    if (!privacy) return toast(t('privacy.statusNeedsConnection'));
    if (a !== 'contacts' && !privacy[a].length) return editAudience(a);
    if (privacy.audience === a) return;
    const r = await setStatusAudience({ audience: a });
    if (r) setPrivacy(r);
  };
  const privacyLabel = !privacy ? t('status.statusPrivacy') : privacy?.audience === 'except' ? t('status.privacyExcluded', { count: privacy.except.length }) : privacy?.audience === 'only' ? t('status.privacyIncluded', { count: privacy.only.length }) : t('status.privacyContacts');

  /** Before posting: only people who'll see it can be mentioned. false = some were dropped (say so, don't post yet). */
  const checkMentions = (): boolean => {
    // the chosen time may have come too close while editing
    const late = scheduleAt ? scheduleProblem(scheduleAt, nowMs()) : null;
    if (late) {
      toast(late);
      setScheduleOpen(true);
      return false;
    }
    const hidden = audience === 'contacts' && privacy
      ? mentions.filter((id) => (privacy.audience === 'except' && privacy.except.includes(id)) || (privacy.audience === 'only' && !privacy.only.includes(id)))
      : [];
    if (!hidden.length) return true;
    statusMentions.set(mentions.filter((id) => !hidden.includes(id)));
    toast(hidden.length === 1 ? t('status.hiddenMentionOne', { name: nameOf(hidden[0]) }) : t('status.hiddenMentionMany', { count: hidden.length }));
    return false;
  };
  const postedToast = (count = 1) => {
    if (scheduleAt) return toast(count > 1 ? t('status.scheduledToastMany', { count, when: scheduleWhen(scheduleAt, nowMs()) }) : t('status.scheduledToastOne', { when: scheduleWhen(scheduleAt, nowMs()) }));
    const cf = audience === 'close_friends';
    toast(mentions.length ? t(cf ? 'status.postedCFMentioned' : 'status.postedContactsMentioned', { count, mentioned: mentions.length }) : t(cf ? 'status.postedCF' : 'status.postedContacts', { count }));
  };

  const openMentions = () => nav.push({ pathname: '/status-mentions', params: { audience } });
  const removeMention = (id: UserId) => statusMentions.set(mentions.filter((x) => x !== id));

  /** "@Name ×" chips — who's mentioned, shown before posting */
  const mentionChips = mentions.length ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, paddingHorizontal: 20, paddingTop: 14 }}>
      {mentions.map((id) => (
        <Pressable key={id} onPress={() => removeMention(id)} accessibilityRole="button" accessibilityLabel={t('status.removeMentionA11y', { name: nameOf(id) })}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 8, paddingVertical: 6, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.38)' }}>
          <AppText color="#fff" style={{ fontFamily: fonts.semibold, fontSize: 14 }}>@{nameOf(id).split(' ')[0]}</AppText>
          <X size={14} color="#fff" />
        </Pressable>
      ))}
    </View>
  ) : null;

  /** Status (Contacts) · 💜 Close friends · send */
  const renderBar = ({ canPost, posting, onPost, bottomInset }: { canPost: boolean; posting: boolean; onPost: () => void; bottomInset: number }) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 10, paddingBottom: bottomInset + 10, backgroundColor: BAR }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={{ flex: 1 }} contentContainerStyle={{ gap: 8 }} accessibilityRole="radiogroup">
        <AudiencePill on={!!scheduleAt} label={scheduleAt ? scheduleWhen(scheduleAt, nowMs()) : t('status.schedule')} lead={<Clock size={18} color="#fff" />} onPress={() => setScheduleOpen(true)} hint={t('status.scheduleHint')} />
        <AudiencePill on={audience === 'contacts'} label={privacyLabel} lead={allowShare ? <Repeat2 size={18} color="#fff" /> : <CircleDashed size={18} color="#fff" />} onPress={() => { pickAudience('contacts'); setSheetOpen(true); }} hint={t('status.audienceHint')} />
        <AudiencePill
          on={audience === 'close_friends'}
          label={audience === 'close_friends' && closeFriends ? t('status.cfCount', { count: closeFriends.length }) : t('status.closeFriends')}
          lead={<AppText style={{ fontSize: 15 }}>💜</AppText>}
          onPress={() => pickAudience('close_friends')}
          onLongPress={() => nav.push('/close-friends')}
          hint={t('status.cfHint')}
        />
      </ScrollView>
      <PressableScale onPress={onPost} disabled={!canPost} accessibilityLabel={scheduleAt ? t('status.scheduleStatus') : t('status.postStatus')} accessibilityState={{ disabled: !canPost }}
        style={{ width: 54, height: 54, borderRadius: 27, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', opacity: canPost || posting ? 1 : 0.6 }}>
        {posting ? <ActivityIndicator color="#fff" /> : scheduleAt ? <Clock size={23} color="#fff" /> : <SendHorizontal size={23} color="#fff" />}
      </PressableScale>
    </View>
  );

  const rows: { key: StatusAudience['audience']; title: string; icon: LucideIcon; sub?: string; list?: 'except' | 'only' }[] = [
    { key: 'contacts', title: t('status.myContacts'), icon: User },
    { key: 'except', title: t('status.myContactsExcept'), icon: UserX, sub: t('status.excludedCount', { count: privacy?.except.length ?? 0 }), list: 'except' },
    { key: 'only', title: t('status.onlyShareWith'), icon: UserCheck, sub: t('status.includedCount', { count: privacy?.only.length ?? 0 }), list: 'only' },
  ];
  /** Choose audience (from the Status (Contacts) pill) */
  const renderSheet = ({ canPost, onPost }: { canPost: boolean; onPost: () => void }) => (
    <>
    <ScheduleSheet visible={scheduleOpen} value={scheduleAt} onClose={() => setScheduleOpen(false)} onDone={(at) => { setScheduleAt(at); setScheduleOpen(false); }} />
    <BottomSheet visible={sheetOpen} onClose={() => setSheetOpen(false)} title={t('status.chooseAudience')}>
      {rows.map((r) => {
        const on = (privacy?.audience ?? 'contacts') === r.key;
        const Icon = r.icon;
        return (
          <Pressable key={r.key} onPress={() => void choosePrivacy(r.key)} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={r.title}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}>
            <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
              <Icon size={22} color={colors.text} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText style={{ fontSize: 16.5 }}>{r.title}</AppText>
              {r.list ? (
                <Pressable onPress={() => editAudience(r.list!)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('status.editA11y', { sub: r.sub ?? '' })} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 4, alignSelf: 'flex-start' }}>
                  <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold, fontSize: 14.5 }}>{t('status.editSuffix', { sub: r.sub ?? '' })}</AppText>
                  <ChevronRight size={16} color={colors.accentText} />
                </Pressable>
              ) : null}
            </View>
            <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: on ? colors.accentText : colors.textSecondary, alignItems: 'center', justifyContent: 'center' }}>
              {on ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: colors.accentText }} /> : null}
            </View>
          </Pressable>
        );
      })}
      {!privacy ? <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 4 }}>{t('status.privacyNeedsServer')}</AppText> : null}
      {shareNotice ? (
        <Animated.View key={allowShare ? 'on' : 'off'} entering={FadeInDown.duration(180)} exiting={FadeOut.duration(120)} accessibilityLiveRegion="polite"
          style={{ flexDirection: 'row', gap: 12, marginHorizontal: 20, marginTop: 14, padding: 14, borderRadius: 16, backgroundColor: allowShare ? colors.accentTint : colors.raised }}>
          {allowShare ? <Repeat2 size={20} color={colors.accentText} /> : <Info size={20} color={colors.textSecondary} />}
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{allowShare ? t('status.sharingAllowed') : t('status.sharingOff')}</AppText>
            <AppText color={colors.textSecondary} style={{ fontSize: 14, marginTop: 2 }}>{allowShare ? ALLOW_SHARE_ON() : ALLOW_SHARE_OFF()}</AppText>
          </View>
          <Pressable onPress={() => setShareNotice(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('status.closeNotice')}><X size={18} color={colors.textSecondary} /></Pressable>
        </Animated.View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingTop: 16, marginTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
        <Pressable
          onPress={toggleAllowShare}
          accessibilityRole="switch" accessibilityState={{ checked: allowShare }} accessibilityLabel={t('status.allowSharing')}
          accessibilityHint={allowShare ? ALLOW_SHARE_ON() : t('status.allowSharingHint')}
          style={({ pressed }) => ({ width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: allowShare ? colors.accentTint : pressed ? colors.border : colors.raised, borderWidth: allowShare ? 1.5 : 0, borderColor: colors.accentText })}>
          <Repeat2 size={23} color={allowShare ? colors.accentText : colors.text} />
        </Pressable>
        <Pressable onPress={() => { setSheetOpen(false); onPost(); }} disabled={!canPost} accessibilityRole="button" accessibilityLabel={t('status.shareStatus')}
          style={({ pressed }) => ({ flex: 1, height: 54, borderRadius: 27, flexDirection: 'row', gap: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.accentTint : colors.accent, opacity: canPost ? 1 : 0.5 })}>
          <AppText color={colors.white} style={{ fontFamily: fonts.semibold, fontSize: 16 }}>{scheduleAt ? t('status.schedule') : t('common.share')}</AppText>
          {scheduleAt ? <Clock size={20} color={colors.white} /> : <SendHorizontal size={20} color={colors.white} />}
        </Pressable>
      </View>
    </BottomSheet>
    </>
  );

  return { audience, mentions, allowShare, scheduleAt: scheduleAt ?? undefined, nameOf, checkMentions, postedToast, openMentions, removeMention, mentionChips, renderBar, renderSheet };
}

type StatusShare = ReturnType<typeof useStatusShare>;
/** The bar and sheet as components, for screens whose onPost reads refs (not allowed in a call made while rendering). */
export function StatusShareBar({ share, ...p }: { share: StatusShare } & Parameters<StatusShare['renderBar']>[0]) {
  return share.renderBar(p);
}
export function StatusShareSheet({ share, ...p }: { share: StatusShare } & Parameters<StatusShare['renderSheet']>[0]) {
  return share.renderSheet(p);
}

/** Status posted from a screen above the composer (the photo editor): the composer closes too. */
let postedFlag = false;
export const statusPostedSignal = {
  raise: () => { postedFlag = true; },
  /** true once, after a status was posted elsewhere */
  take: () => {
    const v = postedFlag;
    postedFlag = false;
    return v;
  },
};

/** for screens that only need to react to a later post (kept tiny on purpose) */
export function useStatusPostedOnFocus(onPosted: () => void) {
  useFocusEffect(useCallback(() => {
    if (statusPostedSignal.take()) onPosted();
  }, [onPosted]));
}

