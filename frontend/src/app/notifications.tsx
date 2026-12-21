import React, { useCallback, useState } from 'react';
import { ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { notificationsLib } from '@/lib/notificationsLib';
import { BellOff, BellRing, ChevronRight, EllipsisVertical, Lightbulb, MessageCircleHeart, Music, PhoneIncoming, RotateCcw, Smartphone, Sparkles, Vibrate, Volume2, Zap } from 'lucide-react-native';
import { Card, Row, SectionLabel, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog, PopupMenu, RadioDialog } from '@/components/Sheets';
import { nativeNotify } from '@/lib/nativeNotify';
import { nav } from '@/lib/nav';
import {
  isDefaultNotify, LIGHT_OPTIONS, lightHex, lightLabel, notifySettings, useNotifySettings, VIBRATE_OPTIONS, vibrateLabel, vibrationPattern,
  type LightColor, type VibrateMode,
} from '@/lib/notifySettings';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

type VibTarget = 'messages' | 'groups' | 'calls' | 'status';
type LightTarget = 'messages' | 'groups';

/**
 * Settings › Notifications (WhatsApp's layout): conversation tones, reminders, then Messages, Groups,
 * Calls and Status — tone, vibrate, light, high priority, reactions — and the app icon badge.
 * ⋮ › Reset notification settings. Changes apply at once, also to pushes while PingUp is closed.
 */
export default function NotificationsScreen() {
  const { toast } = useApp();
  const s = useNotifySettings();
  const [menu, setMenu] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [vib, setVib] = useState<VibTarget | null>(null);
  const [light, setLight] = useState<LightTarget | null>(null);
  const [allowed, setAllowed] = useState(true);
  const [fullScreen, setFullScreen] = useState(true);

  // the phone's own switches win over these settings: say so when PingUp's notifications are off there
  useFocusEffect(useCallback(() => {
    let alive = true;
    void (notificationsLib()?.getPermissionsAsync() ?? Promise.resolve({ granted: false })).then((p) => { if (alive) setAllowed(p.granted); }).catch(() => {});
    setFullScreen(nativeNotify.canUseFullScreenIntent());
    return () => { alive = false; };
  }, []));

  const chevron = <ChevronRight size={16} color={colors.textSecondary} />;
  const vibValue: VibrateMode = vib ? s[vib].vibrate : 'default';
  const lightValue: LightColor = light ? s[light].light : 'white';
  const tone = (cat: VibTarget) => nav.push({ pathname: '/notification-tone', params: { cat } });

  const askPermission = async () => {
    const p = await (notificationsLib()?.requestPermissionsAsync() ?? Promise.resolve(null)).catch(() => null);
    if (p?.granted) setAllowed(true);
    else nativeNotify.openNotificationSettings();
  };

  return (
    <Screen>
      <Header title="Notifications" right={<IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenu(true)} />} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        {!allowed ? (
          <Card>
            <Row icon={BellOff} iconColor={colors.danger} title="Notifications are off" subtitle="PingUp can’t alert you about messages and calls. Tap to turn them on." onPress={() => void askPermission()} wrap />
          </Card>
        ) : null}

        <Card>
          <Row icon={Volume2} title="Conversation tones" subtitle="Play sounds for incoming and outgoing messages." wrap
            right={<Toggle value={s.conversationTones} onChange={(v) => notifySettings.set({ conversationTones: v })} label="Conversation tones" />} />
          <Row icon={BellRing} title="Reminders" subtitle="Get occasional reminders about messages, calls or status updates you haven’t seen" wrap
            right={<Toggle value={s.reminders} onChange={(v) => notifySettings.set({ reminders: v })} label="Reminders" />} />
        </Card>

        <SectionLabel>Messages</SectionLabel>
        <Card>
          <Row icon={Music} title="Notification tone" subtitle={s.messages.tone.title} right={chevron} onPress={() => tone('messages')} />
          <Row icon={Vibrate} title="Vibrate" subtitle={vibrateLabel(s.messages.vibrate)} onPress={() => setVib('messages')} />
          <Row icon={Lightbulb} title="Light" subtitle={lightLabel(s.messages.light)} onPress={() => setLight('messages')} />
          <Row icon={Zap} title="Use high priority notifications" subtitle="Show previews of notifications at the top of the screen" wrap
            right={<Toggle value={s.messages.highPriority} onChange={(v) => notifySettings.update('messages', { highPriority: v })} label="Use high priority notifications for messages" />} />
          <Row icon={MessageCircleHeart} title="Reaction notifications" subtitle="Show notifications for reactions to messages you send" wrap
            right={<Toggle value={s.messages.reactions} onChange={(v) => notifySettings.update('messages', { reactions: v })} label="Reaction notifications for messages" />} />
        </Card>

        <SectionLabel>Groups</SectionLabel>
        <Card>
          <Row icon={Music} title="Notification tone" subtitle={s.groups.tone.title} right={chevron} onPress={() => tone('groups')} />
          <Row icon={Vibrate} title="Vibrate" subtitle={vibrateLabel(s.groups.vibrate)} onPress={() => setVib('groups')} />
          <Row icon={Lightbulb} title="Light" subtitle={lightLabel(s.groups.light)} onPress={() => setLight('groups')} />
          <Row icon={Zap} title="Use high priority notifications" subtitle="Show previews of notifications at the top of the screen" wrap
            right={<Toggle value={s.groups.highPriority} onChange={(v) => notifySettings.update('groups', { highPriority: v })} label="Use high priority notifications for groups" />} />
          <Row icon={MessageCircleHeart} title="Reaction notifications" subtitle="Show notifications for reactions to messages you send" wrap
            right={<Toggle value={s.groups.reactions} onChange={(v) => notifySettings.update('groups', { reactions: v })} label="Reaction notifications for groups" />} />
        </Card>

        <SectionLabel>Calls</SectionLabel>
        <Card>
          <Row icon={PhoneIncoming} title="Ringtone" subtitle={s.calls.ringtone.title} right={chevron} onPress={() => tone('calls')} />
          <Row icon={Vibrate} title="Vibrate" subtitle={vibrateLabel(s.calls.vibrate)} onPress={() => setVib('calls')} />
          {!fullScreen ? (
            <Row icon={Smartphone} iconColor="#FBBF24" title="Full-screen call alerts are off" subtitle="Allow them so calls ring over the lock screen" wrap right={chevron}
              onPress={() => nativeNotify.openFullScreenIntentSettings()} />
          ) : null}
        </Card>

        <SectionLabel>Status</SectionLabel>
        <Card>
          <Row icon={Music} title="Notification tone" subtitle={s.status.tone.title} right={chevron} onPress={() => tone('status')} />
          <Row icon={Vibrate} title="Vibrate" subtitle={vibrateLabel(s.status.vibrate)} onPress={() => setVib('status')} />
          <Row icon={Zap} title="Use high priority notifications" subtitle="Show previews of notifications at the top of the screen" wrap
            right={<Toggle value={s.status.highPriority} onChange={(v) => notifySettings.update('status', { highPriority: v })} label="Use high priority notifications for status" />} />
          <Row icon={Sparkles} title="Reactions" subtitle="Show notifications when you get likes on a status" wrap
            right={<Toggle value={s.status.reactions} onChange={(v) => notifySettings.update('status', { reactions: v })} label="Status reaction notifications" />} />
        </Card>

        <SectionLabel>Home screen notifications</SectionLabel>
        <Card>
          <Row icon={Smartphone} title="App icon badge" subtitle={s.badge === 'open' ? 'Clears when you open PingUp' : 'Clears when you’ve viewed all messages and calls'} wrap right={chevron}
            onPress={() => nav.push('/notification-badge')} />
        </Card>
        <BottomInset extra={24} />
      </ScrollView>

      <RadioDialog visible={!!vib} title="Vibrate" value={vibValue}
        options={VIBRATE_OPTIONS}
        onCancel={() => setVib(null)}
        onOk={(v) => {
          const target = vib!;
          setVib(null);
          notifySettings.update(target, { vibrate: v });
          const pattern = vibrationPattern(v);
          if (pattern.length) nativeNotify.vibrate(pattern, false);
        }} />
      <RadioDialog visible={!!light} title="Light" value={lightValue}
        options={LIGHT_OPTIONS.map((o) => ({ key: o.key, label: o.label, swatch: lightHex(o.key) }))}
        onCancel={() => setLight(null)}
        onOk={(v) => { const target = light!; setLight(null); notifySettings.update(target, { light: v }); }} />

      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[
        { label: 'Reset notification settings', icon: RotateCcw, onPress: () => { setMenu(false); setConfirmReset(true); } },
      ]} />
      <ConfirmDialog visible={confirmReset} title="Reset notification settings?"
        message="All notification settings, including tones, vibration, light and the app icon badge, will go back to their defaults."
        confirmLabel="Reset" destructive={false}
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          if (isDefaultNotify(notifySettings.get())) return toast('Notification settings are already at their defaults');
          notifySettings.reset();
          toast('Notification settings reset');
        }} />
    </Screen>
  );
}
