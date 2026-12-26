import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  CheckCheck, ChevronRight, CircleDashed, Clock, Contact, EyeOff, Info, Keyboard, Link2, Lock, LockKeyhole, Phone, Timer, User, Users,
} from 'lucide-react-native';
import { Card, Row, SectionLabel, Toggle, ValueText } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useAppLock } from '@/lib/appLock';
import { useChatLock } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useProtectIp } from '@/lib/ipProtect';
import { levelSummary, privacy, usePrivacy } from '@/lib/privacySettings';
import type { StatusAudience } from '@/store/live';
import { useApp } from '@/store/AppStore';
import { incognitoKeyboard, useIncognitoSetting } from '@/lib/incognitoKeyboard';
import { linkPreviewSetting, useLinkPreviewsOn } from '@/lib/linkPreviewFetch';
import { colors } from '@/theme';
import { t } from '@/i18n';

const value = (v: string) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: 170 }}>
    <ValueText>{v}</ValueText>
    <ChevronRight size={16} color={colors.textSecondary} />
  </View>
);
const chevron = <ChevronRight size={16} color={colors.textSecondary} />;
const timerLabel = (v: '24h' | '7d' | '90d' | 'off') =>
  v === '24h' ? t('privacy.timerHours', { count: 24 }) : v === '7d' ? t('privacy.timerDays', { count: 7 }) : v === '90d' ? t('privacy.timerDays', { count: 90 }) : t('common.off');

/** Settings › Privacy (WhatsApp layout). Every choice is enforced by the server, not just shown. */
export default function Privacy() {
  const lockedChats = useChatLock().locked.size;
  const appLockOn = useAppLock().enabled;
  const { state, setSetting, getStatusAudience } = useApp();
  const protectIp = useProtectIp();
  const incognito = useIncognitoSetting();
  const linkPreviews = useLinkPreviewsOn();
  const { choices: p } = usePrivacy();
  const [status, setStatus] = useState<StatusAudience | null>(null);

  useEffect(() => { void privacy.refresh(); }, []);
  // on every visit: back from Status privacy the row must show the new choice / count
  useFocusEffect(useCallback(() => {
    let live = true;
    void getStatusAudience().then((a) => { if (live) setStatus(a); });
    return () => { live = false; };
  }, [getStatusAudience]));

  const statusValue = status && status.audience !== 'contacts'
    ? t(status.audience === 'except' ? 'privacy.nExcluded' : 'common.selected', { count: status[status.audience].length })
    : status || !state.live ? t('privacy.levelContacts') : '';

  return (
    <Screen>
      <Header title={t('privacy.title')} />
      <ScrollView>
        <SectionLabel>{t('privacy.personalInfo')}</SectionLabel>
        <Card>
          <Row icon={Clock} title={t('privacy.lastSeenTitle')} right={value(levelSummary(p.lastSeen, p.exceptions.lastSeen.length))} onPress={() => nav.push({ pathname: '/privacy-option', params: { key: 'lastSeen' } })} />
          <Row icon={User} title={t('privacy.avatarTitle')} right={value(levelSummary(p.avatar, p.exceptions.avatar.length))} onPress={() => nav.push({ pathname: '/privacy-option', params: { key: 'avatar' } })} />
          <Row icon={Info} title={t('privacy.aboutTitle')} right={value(levelSummary(p.about, p.exceptions.about.length))} onPress={() => nav.push({ pathname: '/privacy-option', params: { key: 'about' } })} />
          <Row icon={CircleDashed} title={t('privacy.status')} right={value(statusValue)} onPress={() => nav.push('/status-privacy')} />
        </Card>
        <Card style={{ marginTop: 12 }}>
          <Row icon={CheckCheck} title={t('privacy.readReceipts')} wrap
            subtitle={t('privacy.readReceiptsSub')}
            right={<Toggle value={state.settings.readReceipts} onChange={(v) => setSetting('readReceipts', v)} label={t('privacy.readReceipts')} />} />
          <Row icon={EyeOff} title={t('privacy.hideTyping')} subtitle={t('privacy.hideTypingSub')} wrap
            right={<Toggle value={state.settings.hideTyping} onChange={(v) => setSetting('hideTyping', v)} label={t('privacy.hideTyping')} />} />
          <Row icon={Keyboard} title={t('privacy.incognito')} wrap
            subtitle={incognitoKeyboard.native
              ? t('privacy.incognitoSubNative')
              : t('privacy.incognitoSubFallback')}
            right={<Toggle value={incognito} onChange={(v) => incognitoKeyboard.set(v)} label={t('privacy.incognito')} />} />
          <Row icon={Link2} title={t('misc.linkPreviewsTitle')} wrap
            subtitle={t('misc.linkPreviewsSub')}
            right={<Toggle value={linkPreviews} onChange={(v) => linkPreviewSetting.set(v)} label={t('misc.linkPreviewsTitle')} />} />
        </Card>

        <SectionLabel>{t('privacy.disappearing')}</SectionLabel>
        <Card>
          <Row icon={Timer} iconBg={colors.accentTint} iconColor={colors.accentText} title={t('privacy.defaultTimer')} subtitle={t('privacy.defaultTimerSub')} wrap
            right={value(timerLabel(state.disappearing))} onPress={() => nav.push('/disappearing')} />
        </Card>

        <Card style={{ marginTop: 16 }}>
          <Row icon={Users} title={t('privacy.groupsTitle')} right={value(levelSummary(p.groups, p.exceptions.groups.length))} onPress={() => nav.push({ pathname: '/privacy-option', params: { key: 'groups' } })} />
          <Row icon={Phone} title={t('common.calls')} subtitle={[state.settings.silenceUnknown ? t('privacy.silenceUnknown') : t('privacy.silenceUnknownOff'), protectIp ? t('privacy.protectIpOnShort') : null].filter(Boolean).join(' · ')} right={chevron} onPress={() => nav.push('/privacy-calls')} />
          <Row icon={Contact} title={t('privacy.contacts')} subtitle={t('privacy.blockedContactsCount', { count: state.blocked.length })} right={chevron} onPress={() => nav.push('/contact-settings')} />
        </Card>

        <Card style={{ marginTop: 16 }}>
          <Row icon={LockKeyhole} title={t('privacy.appLock')} right={value(appLockOn ? t('common.on') : t('common.off'))} onPress={() => nav.push('/app-lock')} />
          <Row icon={Lock} title={t('privacy.chatLock')} right={value(lockedChats ? t('privacy.lockedChatsCount', { count: lockedChats }) : t('privacy.none'))} onPress={() => nav.push({ pathname: '/chat-unlock', params: { then: 'settings' } })} />
        </Card>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
