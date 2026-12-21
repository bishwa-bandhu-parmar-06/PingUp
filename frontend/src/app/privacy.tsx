import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import {
  CheckCheck, ChevronRight, CircleDashed, Clock, Contact, EyeOff, Info, Lock, LockKeyhole, MapPin, Phone, Timer, User, Users, Wand2,
} from 'lucide-react-native';
import { Card, Row, SectionLabel, Toggle, ValueText } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useAppLock } from '@/lib/appLock';
import { useChatLock } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { levelSummary, privacy, usePrivacy } from '@/lib/privacySettings';
import type { StatusAudience } from '@/store/live';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const value = (v: string) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: 170 }}>
    <ValueText>{v}</ValueText>
    <ChevronRight size={16} color={colors.textSecondary} />
  </View>
);
const chevron = <ChevronRight size={16} color={colors.textSecondary} />;
const TIMER_LABEL = { '24h': '24 hours', '7d': '7 days', '90d': '90 days', off: 'Off' } as const;
const STATUS_LABEL = { contacts: 'My contacts', except: 'My contacts except…', only: 'Only share with…' } as const;

/** Settings › Privacy (WhatsApp layout). Every choice is enforced by the server, not just shown. */
export default function Privacy() {
  const lockedChats = useChatLock().locked.size;
  const appLockOn = useAppLock().enabled;
  const { state, setSetting, getStatusAudience } = useApp();
  const { choices: p, cameraEffects } = usePrivacy();
  const [status, setStatus] = useState<StatusAudience | null>(null);

  useEffect(() => {
    void privacy.refresh();
    let live = true;
    void getStatusAudience().then((a) => { if (live) setStatus(a); });
    return () => { live = false; };
  }, [getStatusAudience]);

  const statusValue = status ? (status.audience === 'contacts' ? 'My contacts' : `${status[status.audience].length} ${status.audience === 'except' ? 'excluded' : 'selected'}`) : STATUS_LABEL.contacts;

  return (
    <Screen>
      <Header title="Privacy" />
      <ScrollView>
        <SectionLabel>Who can see my personal info</SectionLabel>
        <Card>
          <Row icon={Clock} title="Last seen and online" right={value(levelSummary(p.lastSeen, p.exceptions.lastSeen.length))} onPress={() => nav.push({ pathname: '/privacy-option', params: { key: 'lastSeen' } })} />
          <Row icon={User} title="Profile photo" right={value(levelSummary(p.avatar, p.exceptions.avatar.length))} onPress={() => nav.push({ pathname: '/privacy-option', params: { key: 'avatar' } })} />
          <Row icon={Info} title="About" right={value(levelSummary(p.about, p.exceptions.about.length))} onPress={() => nav.push({ pathname: '/privacy-option', params: { key: 'about' } })} />
          <Row icon={CircleDashed} title="Status" right={value(statusValue)} onPress={() => nav.push('/status-privacy')} />
        </Card>
        <Card style={{ marginTop: 12 }}>
          <Row icon={CheckCheck} title="Read receipts" wrap
            subtitle="If turned off, you won’t send or receive read receipts. Read receipts are always sent for group chats."
            right={<Toggle value={state.settings.readReceipts} onChange={(v) => setSetting('readReceipts', v)} label="Read receipts" />} />
          <Row icon={EyeOff} title="Hide typing indicator" subtitle="Others won’t see when you’re typing" wrap
            right={<Toggle value={state.settings.hideTyping} onChange={(v) => setSetting('hideTyping', v)} label="Hide typing indicator" />} />
        </Card>

        <SectionLabel>Disappearing messages</SectionLabel>
        <Card>
          <Row icon={Timer} iconBg={colors.accentTint} iconColor={colors.accentText} title="Default message timer" subtitle="Start new chats with disappearing messages set to your timer" wrap
            right={value(TIMER_LABEL[state.disappearing])} onPress={() => nav.push('/disappearing')} />
        </Card>

        <Card style={{ marginTop: 16 }}>
          <Row icon={Users} title="Groups" right={value(levelSummary(p.groups, p.exceptions.groups.length))} onPress={() => nav.push({ pathname: '/privacy-option', params: { key: 'groups' } })} />
          <Row icon={MapPin} title="Live location" subtitle="None" right={chevron} onPress={() => nav.push('/live-location')} />
          <Row icon={Phone} title="Calls" subtitle={state.settings.silenceUnknown ? 'Silence unknown callers' : 'Silence unknown callers is off'} right={chevron} onPress={() => nav.push('/privacy-calls')} />
          <Row icon={Contact} title="Contacts" subtitle={`Blocked contacts: ${state.blocked.length}`} right={chevron} onPress={() => nav.push('/contact-settings')} />
        </Card>

        <Card style={{ marginTop: 16 }}>
          <Row icon={LockKeyhole} title="App lock" right={value(appLockOn ? 'On' : 'Off')} onPress={() => nav.push('/app-lock')} />
          <Row icon={Lock} title="Chat lock" right={value(lockedChats ? `${lockedChats} chat${lockedChats === 1 ? '' : 's'}` : 'None')} onPress={() => nav.push({ pathname: '/chat-unlock', params: { then: 'settings' } })} />
          <Row icon={Wand2} title="Allow camera effects" wrap
            subtitle="Show the Effects button in the PingUp camera. Effects themselves are coming soon."
            right={<Toggle value={cameraEffects} onChange={(v) => privacy.setCameraEffects(v)} label="Allow camera effects" />} />
        </Card>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
