import React, { useCallback, useState } from 'react';
import { AppState, Platform, ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { notificationsLib } from '@/lib/notificationsLib';
import { BatteryCharging, BellOff, BellRing, EyeOff, Lock, Moon, Power, ChevronRight, EllipsisVertical, Lightbulb, MessageCircleHeart, Music, PhoneIncoming, RotateCcw, Smartphone, Sparkles, Vibrate, Volume2, Zap } from 'lucide-react-native';
import { Card, Row, SectionLabel, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog, PopupMenu, RadioDialog } from '@/components/Sheets';
import { withSystemUi } from '@/lib/appLock';
import { backgroundHelp } from '@/lib/backgroundHelp';
import { callCapabilities } from '@/lib/callCapsCore';
import { nativeNotify } from '@/lib/nativeNotify';
import { nav } from '@/lib/nav';
import {
  LIGHT_OPTIONS, lightHex, lightLabel, notifySettings, toneTitle, useNotifySettings, VIBRATE_OPTIONS, vibrateLabel, vibrationPattern,
  type LightColor, type VibrateMode,
} from '@/lib/notifySettings';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

type VibTarget = 'messages' | 'groups' | 'calls' | 'status';
type LightTarget = 'messages' | 'groups';

/** Settings › Notifications: tones, vibration, light, priority and reactions per type, plus the app icon badge. */
export default function NotificationsScreen() {
  const { toast } = useApp();
  const s = useNotifySettings();
  const [menu, setMenu] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [vib, setVib] = useState<VibTarget | null>(null);
  const [light, setLight] = useState<LightTarget | null>(null);
  const [allowed, setAllowed] = useState(true);
  const [fullScreen, setFullScreen] = useState(true);
  const [bgHelp, setBgHelp] = useState(false);
  // which phone settings this maker needs (Samsung: never sleeping; Xiaomi: auto-start + lock screen)
  const [oemSteps] = useState(() => callCapabilities(Number(Platform.Version) || 0, backgroundHelp.maker()).oemSteps);

  // the phone's own switches win over these settings: say so when Vaanio's notifications are off there
  useFocusEffect(useCallback(() => {
    let alive = true;
    const read = () => {
      void (notificationsLib()?.getPermissionsAsync() ?? Promise.resolve({ granted: false })).then((p) => { if (alive) setAllowed(p.granted); }).catch(() => {});
      setFullScreen(nativeNotify.canUseFullScreenIntent());
      setBgHelp(backgroundHelp.shouldShow());
    };
    read();
    // back from the phone's settings: this screen never lost focus
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') read(); });
    return () => { alive = false; sub.remove(); };
  }, []));

  const chevron = <ChevronRight size={16} color={colors.textSecondary} />;
  const vibValue: VibrateMode = vib ? s[vib].vibrate : 'default';
  const lightValue: LightColor = light ? s[light].light : 'white';
  const tone = (cat: VibTarget) => nav.push({ pathname: '/notification-tone', params: { cat } });

  const askPermission = async () => {
    const p = await withSystemUi(() => notificationsLib()?.requestPermissionsAsync() ?? Promise.resolve(null)).catch(() => null);
    if (p?.granted) setAllowed(true);
    else nativeNotify.openNotificationSettings();
  };

  return (
    <Screen>
      <Header title={t('notify.title')} right={<IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenu(true)} />} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        {!allowed ? (
          <Card style={{ marginBottom: 12 }}>
            <Row icon={BellOff} iconColor={colors.danger} title={t('notify.offTitle')} subtitle={t('notify.offSub')} onPress={() => void askPermission()} wrap />
          </Card>
        ) : null}

        {bgHelp ? (
          <>
            <SectionLabel>{t('notify.bgTitle')}</SectionLabel>
            <Card style={{ marginBottom: 12 }}>
              <Row icon={Smartphone} title={backgroundHelp.restricted() ? t('notify.bgRestrictedSub') : t('notify.bgSub')} wrap />
              {oemSteps.includes('samsungNeverSleep') ? (
                <Row icon={Moon} title={t('notify.bgSamsungSleep')} subtitle={t('notify.bgSamsungSleepSub')} onPress={() => backgroundHelp.openSamsungBattery()} wrap />
              ) : (
                <Row icon={Power} title={t('notify.bgAutostart')} subtitle={t('notify.bgAutostartSub')} onPress={() => backgroundHelp.openAutostart()} wrap />
              )}
              {oemSteps.includes('miuiLockScreen') ? (
                <Row icon={Lock} title={t('notify.bgLockScreen')} subtitle={t('notify.bgLockScreenSub')} onPress={() => backgroundHelp.openLockScreen()} wrap />
              ) : null}
              <Row icon={BatteryCharging} title={t('notify.bgBattery')} subtitle={t('notify.bgBatterySub')} onPress={() => backgroundHelp.openBattery()} wrap />
              {backgroundHelp.restricted() ? null : (
                <Row icon={EyeOff} title={t('notify.bgHide')} onPress={() => { backgroundHelp.hide(); setBgHelp(false); }} />
              )}
            </Card>
          </>
        ) : null}

        <Card>
          <Row icon={Volume2} title={t('notify.convTones')} subtitle={t('notify.convTonesSub')} wrap
            right={<Toggle value={s.conversationTones} onChange={(v) => notifySettings.set({ conversationTones: v })} label={t('notify.convTones')} />} />
          <Row icon={BellRing} title={t('notify.reminders')} subtitle={t('notify.remindersSub')} wrap
            right={<Toggle value={s.reminders} onChange={(v) => notifySettings.set({ reminders: v })} label={t('notify.reminders')} />} />
        </Card>

        <SectionLabel>{t('notify.sectionMessages')}</SectionLabel>
        <Card>
          <Row icon={Music} title={t('notify.tone')} subtitle={toneTitle(s.messages.tone)} right={chevron} onPress={() => tone('messages')} />
          <Row icon={Vibrate} title={t('notify.vibrate')} subtitle={vibrateLabel(s.messages.vibrate)} onPress={() => setVib('messages')} />
          <Row icon={Lightbulb} title={t('notify.light')} subtitle={lightLabel(s.messages.light)} onPress={() => setLight('messages')} />
          <Row icon={Zap} title={t('notify.highPriority')} subtitle={t('notify.highPrioritySub')} wrap
            right={<Toggle value={s.messages.highPriority} onChange={(v) => notifySettings.update('messages', { highPriority: v })} label={t('notify.highPriorityMessagesA11y')} />} />
          <Row icon={MessageCircleHeart} title={t('notify.reactionNotifs')} subtitle={t('notify.reactionNotifsSub')} wrap
            right={<Toggle value={s.messages.reactions} onChange={(v) => notifySettings.update('messages', { reactions: v })} label={t('notify.reactionMessagesA11y')} />} />
        </Card>

        <SectionLabel>{t('notify.sectionGroups')}</SectionLabel>
        <Card>
          <Row icon={Music} title={t('notify.tone')} subtitle={toneTitle(s.groups.tone)} right={chevron} onPress={() => tone('groups')} />
          <Row icon={Vibrate} title={t('notify.vibrate')} subtitle={vibrateLabel(s.groups.vibrate)} onPress={() => setVib('groups')} />
          <Row icon={Lightbulb} title={t('notify.light')} subtitle={lightLabel(s.groups.light)} onPress={() => setLight('groups')} />
          <Row icon={Zap} title={t('notify.highPriority')} subtitle={t('notify.highPrioritySub')} wrap
            right={<Toggle value={s.groups.highPriority} onChange={(v) => notifySettings.update('groups', { highPriority: v })} label={t('notify.highPriorityGroupsA11y')} />} />
          <Row icon={MessageCircleHeart} title={t('notify.reactionNotifs')} subtitle={t('notify.reactionNotifsSub')} wrap
            right={<Toggle value={s.groups.reactions} onChange={(v) => notifySettings.update('groups', { reactions: v })} label={t('notify.reactionGroupsA11y')} />} />
        </Card>

        <SectionLabel>{t('common.calls')}</SectionLabel>
        <Card>
          <Row icon={PhoneIncoming} title={t('notify.ringtone')} subtitle={toneTitle(s.calls.ringtone, true)} right={chevron} onPress={() => tone('calls')} />
          <Row icon={Vibrate} title={t('notify.vibrate')} subtitle={vibrateLabel(s.calls.vibrate)} onPress={() => setVib('calls')} />
          {!fullScreen ? (
            <Row icon={Smartphone} iconColor="#FBBF24" title={t('notify.fullScreenOff')} subtitle={t('notify.fullScreenOffSub')} wrap right={chevron}
              onPress={() => nativeNotify.openFullScreenIntentSettings()} />
          ) : null}
        </Card>

        <SectionLabel>{t('notify.sectionStatus')}</SectionLabel>
        <Card>
          <Row icon={Music} title={t('notify.tone')} subtitle={toneTitle(s.status.tone)} right={chevron} onPress={() => tone('status')} />
          <Row icon={Vibrate} title={t('notify.vibrate')} subtitle={vibrateLabel(s.status.vibrate)} onPress={() => setVib('status')} />
          <Row icon={Zap} title={t('notify.highPriority')} subtitle={t('notify.highPrioritySub')} wrap
            right={<Toggle value={s.status.highPriority} onChange={(v) => notifySettings.update('status', { highPriority: v })} label={t('notify.highPriorityStatusA11y')} />} />
          <Row icon={Sparkles} title={t('notify.statusReactions')} subtitle={t('notify.statusReactionsSub')} wrap
            right={<Toggle value={s.status.reactions} onChange={(v) => notifySettings.update('status', { reactions: v })} label={t('notify.statusReactionsA11y')} />} />
        </Card>

        <SectionLabel>{t('notify.homeScreen')}</SectionLabel>
        <Card>
          <Row icon={Smartphone} title={t('notify.badge')} subtitle={s.badge === 'open' ? t('notify.badgeOpen') : t('notify.badgeViewed')} wrap right={chevron}
            onPress={() => nav.push('/notification-badge')} />
        </Card>
        <BottomInset extra={24} />
      </ScrollView>

      <RadioDialog visible={!!vib} title={t('notify.vibrate')} value={vibValue}
        options={VIBRATE_OPTIONS}
        onCancel={() => setVib(null)}
        onOk={(v) => {
          const target = vib!;
          setVib(null);
          notifySettings.update(target, { vibrate: v });
          // Calls preview the ringing pattern (once through), not the message buzz
          const pattern = vibrationPattern(v, target === 'calls');
          if (pattern.length) nativeNotify.vibrate(pattern, false);
        }} />
      <RadioDialog visible={!!light} title={t('notify.light')} value={lightValue}
        options={LIGHT_OPTIONS.map((o) => ({ key: o.key, label: o.label, swatch: lightHex(o.key) }))}
        onCancel={() => setLight(null)}
        onOk={(v) => { const target = light!; setLight(null); notifySettings.update(target, { light: v }); }} />

      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[
        { label: t('notify.resetMenu'), icon: RotateCcw, onPress: () => { setMenu(false); setConfirmReset(true); } },
      ]} />
      <ConfirmDialog visible={confirmReset} title={t('notify.resetTitle')}
        message={t('notify.resetMessage')}
        confirmLabel={t('notify.reset')} destructive={false}
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          // always reset: even at the defaults it re-creates the channels changed in the phone's settings
          notifySettings.reset();
          toast(t('notify.resetDone'));
        }} />
    </Screen>
  );
}
