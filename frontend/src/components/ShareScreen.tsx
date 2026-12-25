import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MonitorUp, ScreenShare, Volume2, VolumeX, type LucideIcon } from 'lucide-react-native';
import { firstName } from '@/data/people';
import { appLockSession, withSystemUi } from '@/lib/appLock';
import { callColors } from '@/lib/callsTheme';
import { devBuildNotice, rtcAvailable, screenShareSupported } from '@/lib/features';
import { groupCall, sharerOf, type GroupRoom } from '@/lib/groupCall';
import { pip } from '@/lib/pip';
import { callEngine } from '@/lib/rtc';
import { screenAudioSupported } from '@/lib/rtc/screenCapture';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors as appColors, fonts } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { RtcVideo } from './RtcVideo';
import { BottomSheet } from './Sheets';

/** Android's own question opens over the call: no picture-in-picture and no app lock for it. */
export async function askForScreen(start: () => Promise<boolean>): Promise<boolean> {
  await pip.pause();
  return withSystemUi(start);
}

/** Share screen in a group call (1-to-1 calls: useCallActions). */
export function useGroupShare(room: GroupRoom | null) {
  const { toast } = useApp();
  const [asking, setAsking] = useState(false);
  const by = room ? sharerOf(room) : null;
  return {
    asking,
    close: () => setAsking(false),
    toggle() {
      if (!room) return;
      if (room.sharing) return groupCall.stopScreenShare();
      if (by) return toast(t('callScreen.alreadySharing', { name: firstName(by) }));
      if (!screenShareSupported) return toast(rtcAvailable ? t('callScreen.shareAndroid') : devBuildNotice());
      if (room.joined.length < 2) return toast(t('callScreen.shareAfterConnect'));
      setAsking(true);
    },
    async start(audio: boolean) {
      if (!(await askForScreen(async () => { await callEngine.stopAllShares(); return groupCall.startScreenShare({ audio }); }))) return toast(t('callScreen.shareCancelled'));
      if (audio && !groupCall.getState().room?.sharingAudio) toast(t('callScreen.shareNoAudio'));
    },
  };
}

function Choice({ icon: Icon, title, sub, disabled, onPress }: { icon: LucideIcon; title: string; sub: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 14, opacity: disabled ? 0.5 : 1, backgroundColor: pressed ? appColors.raised : 'transparent' })}
    >
      <View style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: appColors.raised }}>
        <Icon size={21} color={appColors.accentText} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }}>{title}</AppText>
        <AppText variant="caption" color={appColors.textSecondary} style={{ marginTop: 2 }}>{sub}</AppText>
      </View>
    </Pressable>
  );
}

/** Asked before Android's own question: the screen alone, or with what the phone plays. */
export function ShareSheet({ visible, onClose, onStart }: { visible: boolean; onClose: () => void; onStart: (audio: boolean) => void }) {
  const pick = (audio: boolean) => { onClose(); onStart(audio); };
  const audioOk = screenAudioSupported();
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('callScreen.shareTitle')}>
      <AppText variant="caption" color={appColors.textSecondary} style={{ paddingHorizontal: 20, paddingBottom: 8 }}>{t('callScreen.shareInfo')}</AppText>
      <Choice icon={ScreenShare} title={t('callScreen.shareOnly')} sub={t('callScreen.shareOnlySub')} onPress={() => pick(false)} />
      <Choice icon={Volume2} title={t('callScreen.shareAudio')} sub={audioOk ? t('callScreen.shareAudioSub') : t('callScreen.shareAudioOld')} disabled={!audioOk} onPress={() => pick(true)} />
      {appLockSession.get().enabled ? <AppText variant="caption" color={appColors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 8 }}>{t('callScreen.shareLockNote')}</AppText> : null}
    </BottomSheet>
  );
}

/** One person in the row under a shared screen. */
export function ShareTile({ id, name, url, mirror, rev }: { id: string; name: string; url?: string | null; mirror?: boolean; rev?: number }) {
  const colors = callColors();
  return (
    <View style={{ width: 92, height: 122, borderRadius: 16, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised }}>
      {url ? <RtcVideo key={rev} url={url} mirror={mirror} style={StyleSheet.absoluteFill} /> : <Avatar id={id} size={48} />}
      <View style={{ position: 'absolute', left: 6, right: 6, bottom: 6, alignItems: 'flex-start' }}>
        <View style={{ maxWidth: '100%', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.65)' }}>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 11 }} color="#fff" numberOfLines={1}>{name}</AppText>
        </View>
      </View>
    </View>
  );
}

const HIDE_AFTER_MS = 5000;

/** The call while someone shares: the screen (or, for the sharer, a card with Stop) takes the space and the people
 *  sit in a row below it (beside it in landscape), so nothing covers what is shown. */
export function ShareStage({ mine, url, rev, audio, onStop, header, notice, people, controls }: {
  mine: boolean; url?: string | null; rev?: number; audio?: boolean; onStop: () => void;
  header: React.ReactNode; /** always visible (recording) */ notice?: React.ReactNode; people: React.ReactNode; controls: React.ReactNode;
}) {
  const colors = callColors();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const wide = width > height;
  const [shown, setShown] = useState(true);
  const [touched, setTouched] = useState(0);
  const [reader, setReader] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isScreenReaderEnabled().then(setReader).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setReader);
    return () => sub.remove();
  }, []);
  // watching: the controls step aside by themselves, a tap brings them back
  const hides = !mine && !reader;
  useEffect(() => {
    if (!hides || !shown) return;
    const timer = setTimeout(() => setShown(false), HIDE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [hides, shown, touched]);
  const open = shown || !hides;
  // hidden, not removed: an open menu or sheet inside stays open
  const chrome = open ? null : ({ display: 'none' } as const);
  const touch = () => setTouched((n) => n + 1);

  const row = (
    <View style={{ flexDirection: wide ? 'column' : 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 8, padding: 8 }}>{people}</View>
  );
  return (
    <View style={{ flex: 1 }}>
      <View style={chrome} onTouchStart={touch}>{header}</View>
      {notice}
      <View style={{ flex: 1, flexDirection: wide ? 'row' : 'column' }}>
        {mine ? (
          // scrolls where there is little height (landscape), so Stop stays reachable
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, paddingVertical: 8, gap: 10 }}>
            <MonitorUp size={40} color={colors.accentText} />
            <AppText variant="h1" color="#fff" style={{ fontSize: 22, textAlign: 'center' }} accessibilityLiveRegion="polite">{t('callScreen.youSharing')}</AppText>
            <AppText color="rgba(255,255,255,0.75)" style={{ textAlign: 'center' }}>{t('callScreen.youSharingInfo')}</AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {audio ? <Volume2 size={15} color="#fff" /> : <VolumeX size={15} color="rgba(255,255,255,0.75)" />}
              <AppText variant="caption" color="rgba(255,255,255,0.75)">{audio ? t('callScreen.audioShared') : t('callScreen.audioNotShared')}</AppText>
            </View>
            <Pressable onPress={onStop} accessibilityRole="button"
              style={({ pressed }) => ({ marginTop: 8, minHeight: 48, paddingHorizontal: 24, borderRadius: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.endCall, opacity: pressed ? 0.8 : 1 })}>
              <AppText style={{ fontFamily: fonts.semibold }} color="#fff">{t('callScreen.stopShare')}</AppText>
            </Pressable>
          </ScrollView>
        ) : (
          <Pressable style={{ flex: 1 }} onPress={() => setShown((v) => !v)} accessibilityRole="button" accessibilityLabel={open ? t('callScreen.hideControls') : t('callScreen.showControls')}>
            {url ? <RtcVideo key={rev} url={url} style={{ flex: 1 }} fit="contain" /> : null}
          </Pressable>
        )}
        {row}
      </View>
      <View style={chrome} onTouchStart={touch}>{controls}</View>
      {open ? null : <View style={{ height: insets.bottom }} />}
    </View>
  );
}
