import React from 'react';
import { ScrollView, View } from 'react-native';
import { useScreenParams } from '@/lib/settingsPane';
import { ChevronRight, FileText, Flag, Gavel, Scale, ShieldCheck, Trash2, Users, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, Row } from '@/components/Controls';
import { Header } from '@/components/Header';
import { LegalText } from '@/components/LegalText';
import { BottomInset, Screen } from '@/components/Screen';
import { LEGAL_CONTACT, LEGAL_DOCS, LEGAL_INDEX, LEGAL_VERSION, type LegalDocId } from '@/lib/legal';
import { LEGAL_HAS_PLACEHOLDERS } from '@/lib/legalDocs.generated';
import { nav } from '@/lib/nav';
import { isApiConfigured } from '@/services/api';
import { colors } from '@/theme';
import { getLocale, t } from '@/i18n';

const ICONS: Record<LegalDocId, LucideIcon> = { privacy: ShieldCheck, terms: Scale, guidelines: Users, grievance: Gavel, deletion: Trash2 };

/** Settings › Legal & policies — the Privacy Policy, Terms, Community Guidelines, Grievance Officer and
 *  account-deletion notice, readable offline (bundled with the app). `?doc=privacy` opens one directly. */
export default function Legal() {
  const { doc } = useScreenParams<{ doc?: string }>();
  const chevron = <ChevronRight size={18} color={colors.textSecondary} />;
  const current = doc && Object.hasOwn(LEGAL_DOCS, doc) ? LEGAL_DOCS[doc as LegalDocId] : undefined;

  if (current) {
    return (
      <Screen>
        <Header title={current.title.replace(/^(?:Vaanio|PingUp)\s+/, '')} />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8 }}>
          <AppText variant="h2" style={{ marginBottom: 4 }}>{current.title}</AppText>
          {getLocale() !== 'en' ? <AppText variant="caption" color={colors.textSecondary} style={{ marginBottom: 8 }}>{t('language.legalEnglishNote')}</AppText> : null}
          <LegalText blocks={current.blocks} />
          <BottomInset extra={24} />
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title={t('notify.legalTitle')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          {LEGAL_INDEX.map((d) => (
            <Row
              key={d.id}
              icon={ICONS[d.id]}
              title={LEGAL_DOCS[d.id].title.replace(/^(?:Vaanio|PingUp)\s+/, '')}
              subtitle={d.subtitle}
              right={chevron}
              onPress={() => nav.push({ pathname: '/legal', params: { doc: d.id } })}
            />
          ))}
        </Card>
        <Card style={{ marginTop: 16 }}>
          {isApiConfigured ? <Row icon={Flag} title={t('notify.myReports')} subtitle={t('notify.myReportsSub')} right={chevron} onPress={() => nav.push('/my-reports')} /> : null}
          <Row icon={FileText} title={t('notify.grievanceOfficer')} subtitle={`${LEGAL_CONTACT.GRIEVANCE_OFFICER_NAME} · ${LEGAL_CONTACT.GRIEVANCE_EMAIL}`} wrap onPress={() => nav.push({ pathname: '/legal', params: { doc: 'grievance' } })} right={chevron} />
        </Card>
        <View style={{ paddingHorizontal: 24, paddingTop: 16, gap: 6 }}>
          <AppText variant="caption" color={colors.textSecondary}>{t('notify.legalVersion', { version: LEGAL_VERSION })}</AppText>
          {getLocale() !== 'en' ? <AppText variant="caption" color={colors.textSecondary}>{t('language.legalEnglishNote')}</AppText> : null}
          {LEGAL_HAS_PLACEHOLDERS && __DEV__ ? (
            <AppText variant="caption" color={colors.danger}>Development build: fill in legal/legal.config.json and run node legal/build.mjs --release before launch.</AppText>
          ) : null}
        </View>
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
