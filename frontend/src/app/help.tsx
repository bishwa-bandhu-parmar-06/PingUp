import React, { useState } from 'react';
import { Linking, ScrollView } from 'react-native';
import { ChevronRight, CircleArrowUp, FileText, Flag, Gavel, LifeBuoy, ShieldCheck, Stethoscope, Users } from 'lucide-react-native';
import { Card, Row } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { appUpdate, useAppUpdate, VERSION_LABEL } from '@/lib/appUpdate';
import { LEGAL_CONTACT } from '@/lib/legal';
import { nav } from '@/lib/nav';
import { isApiConfigured } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const isEmail = (s: string) => /^[^\s@[\]]+@[^\s@[\]]+\.[^\s@[\]]+$/.test(s);

/** Settings › Help: contact, grievance officer, reports, policies, diagnostics, app version. */
export default function Help() {
  const { toast } = useApp();
  const { status, info } = useAppUpdate();
  const [checking, setChecking] = useState(false);
  const checkForUpdate = async () => {
    if (checking) return;
    setChecking(true);
    try {
      if ((await appUpdate.check()) === 'none') toast('You have the latest version');
      else if (!(await appUpdate.open())) toast('Couldn’t open Google Play. Search for PingUp there to update.');
    } catch {
      toast('Couldn’t check for updates. Try again when you’re online.');
    } finally {
      setChecking(false);
    }
  };
  const versionNote = checking ? 'Checking for updates…' : status === 'none' ? 'Tap to check for updates' : `${info?.latest ?? 'A new version'} is available. Tap to update`;
  const chevron = <ChevronRight size={18} color={colors.textSecondary} />;
  const mail = (to: string, subject: string) => () => {
    if (!isEmail(to)) { toast('Support email isn’t configured yet'); return; }
    void Linking.openURL(`mailto:${to}?subject=${encodeURIComponent(subject)}`).catch(() => toast(`Write to ${to}`));
  };
  const doc = (d: string) => () => nav.push({ pathname: '/legal', params: { doc: d } });
  return (
    <Screen>
      <Header title="Help" />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row icon={LifeBuoy} title="Contact support" subtitle={LEGAL_CONTACT.SUPPORT_EMAIL} onPress={mail(LEGAL_CONTACT.SUPPORT_EMAIL, 'PingUp support')} right={chevron} />
          <Row icon={Gavel} title="Grievance Officer" subtitle="Complaints: acknowledged in 24 hours, resolved in 7 days" wrap onPress={doc('grievance')} right={chevron} />
          {isApiConfigured ? <Row icon={Flag} title="My reports" subtitle="Reports you’ve sent and their status" onPress={() => nav.push('/my-reports')} right={chevron} /> : null}
        </Card>
        <Card style={{ marginTop: 16 }}>
          <Row icon={ShieldCheck} title="Privacy policy" subtitle="What PingUp stores, where, and for how long" onPress={doc('privacy')} right={chevron} />
          <Row icon={FileText} title="Terms of service" subtitle="The rules for using PingUp" onPress={doc('terms')} right={chevron} />
          <Row icon={Users} title="Community guidelines" subtitle="What isn’t allowed, and how to stay safe" onPress={doc('guidelines')} right={chevron} />
        </Card>
        <Card style={{ marginTop: 16 }}>
          <Row icon={Stethoscope} title="Diagnostics & error logs" subtitle="View, share or clear (no personal data)" onPress={() => nav.push('/diagnostics')} right={chevron} />
          {isApiConfigured ? <Row icon={CircleArrowUp} title={`PingUp ${VERSION_LABEL}`} subtitle={versionNote} onPress={() => void checkForUpdate()} right={chevron} /> : null}
        </Card>
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
