import React, { useState, useSyncExternalStore } from 'react';
import { Linking, ScrollView } from 'react-native';
import { Bug, ChevronRight, CircleArrowUp, FileText, Flag, Gavel, LifeBuoy, ShieldCheck, Stethoscope, Users } from 'lucide-react-native';
import { Card, Row, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { appUpdate, useAppUpdate, VERSION_LABEL } from '@/lib/appUpdate';
import { crashAutoSend } from '@/lib/crashUpload';
import { LEGAL_CONTACT } from '@/lib/legal';
import { nav } from '@/lib/nav';
import { isApiConfigured } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

const isEmail = (s: string) => /^[^\s@[\]]+@[^\s@[\]]+\.[^\s@[\]]+$/.test(s);

/** Settings › Help: contact, grievance officer, reports, policies, diagnostics, app version. */
export default function Help() {
  const { toast } = useApp();
  const { status, info } = useAppUpdate();
  const [checking, setChecking] = useState(false);
  const autoSend = useSyncExternalStore(crashAutoSend.subscribe, crashAutoSend.get);
  const checkForUpdate = async () => {
    if (checking) return;
    setChecking(true);
    try {
      if ((await appUpdate.check()) === 'none') toast(t('notify.latestVersion'));
      else if (!(await appUpdate.open())) toast(t('notify.playOpenFailed'));
    } catch {
      toast(t('notify.updateCheckFailed'));
    } finally {
      setChecking(false);
    }
  };
  const versionNote = checking ? t('notify.checkingUpdates') : status === 'none' ? t('notify.tapToCheck') : info?.latest ? t('notify.updateAvailable', { version: info.latest }) : t('notify.newVersionAvailable');
  const chevron = <ChevronRight size={18} color={colors.textSecondary} />;
  const mail = (to: string, subject: string) => () => {
    if (!isEmail(to)) { toast(t('notify.supportNotConfigured')); return; }
    void Linking.openURL(`mailto:${to}?subject=${encodeURIComponent(subject)}`).catch(() => toast(t('notify.writeTo', { email: to })));
  };
  const doc = (d: string) => () => nav.push({ pathname: '/legal', params: { doc: d } });
  return (
    <Screen>
      <Header title={t('notify.helpTitle')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row icon={LifeBuoy} title={t('notify.contactSupport')} subtitle={LEGAL_CONTACT.SUPPORT_EMAIL} onPress={mail(LEGAL_CONTACT.SUPPORT_EMAIL, t('misc.supportSubject'))} right={chevron} />
          <Row icon={Gavel} title={t('notify.grievanceOfficer')} subtitle={t('notify.grievanceSub')} wrap onPress={doc('grievance')} right={chevron} />
          {isApiConfigured ? <Row icon={Flag} title={t('notify.myReports')} subtitle={t('notify.myReportsSub')} onPress={() => nav.push('/my-reports')} right={chevron} /> : null}
        </Card>
        <Card style={{ marginTop: 16 }}>
          <Row icon={ShieldCheck} title={t('notify.privacyPolicy')} subtitle={t('notify.privacyPolicySub')} onPress={doc('privacy')} right={chevron} />
          <Row icon={FileText} title={t('notify.terms')} subtitle={t('notify.termsSub')} onPress={doc('terms')} right={chevron} />
          <Row icon={Users} title={t('notify.guidelines')} subtitle={t('notify.guidelinesSub')} onPress={doc('guidelines')} right={chevron} />
        </Card>
        <Card style={{ marginTop: 16 }}>
          <Row icon={Stethoscope} title={t('notify.diagnostics')} subtitle={t('notify.diagnosticsSub')} onPress={() => nav.push('/diagnostics')} right={chevron} />
          {isApiConfigured ? (
            <Row icon={Bug} title={t('notify.crashAuto')} wrap
              subtitle={t('notify.crashAutoSub')}
              right={<Toggle value={autoSend} onChange={crashAutoSend.set} label={t('notify.crashAuto')} />} />
          ) : null}
          {isApiConfigured ? <Row icon={CircleArrowUp} title={`PingUp ${VERSION_LABEL}`} subtitle={versionNote} onPress={() => void checkForUpdate()} right={chevron} /> : null}
        </Card>
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
