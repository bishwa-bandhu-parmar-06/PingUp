import React from 'react';
import { ScrollView } from 'react-native';
import { useScreenParams } from '@/lib/settingsPane';
import { ChevronRight } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';
import { LEVEL_LABEL, ONLINE_LABEL, PAGES, privacy, usePrivacy, type ListKey, type Level, type OnlineLevel } from '@/lib/privacySettings';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

const KEYS: ListKey[] = ['lastSeen', 'avatar', 'about', 'groups'];

/** Settings › Privacy › Last seen and online / Profile photo / About / Groups: one page each (`?key=`). "My
 *  contacts except…" opens the contact picker; the server enforces the choice. */
export default function PrivacyOption() {
  const raw = useScreenParams<{ key?: string }>().key;
  const key: ListKey = KEYS.includes(raw as ListKey) ? (raw as ListKey) : 'lastSeen';
  const page = PAGES[key];
  const { toast } = useApp();
  const { choices } = usePrivacy();
  const current = choices[key] as Level;
  const excluded = choices.exceptions[key].length;

  const openPicker = () => nav.push({ pathname: '/status-audience', params: { setting: key } });
  const choose = async (level: Level) => {
    // "except" with nobody picked yet: pick first (the picker saves the list and the choice)
    if (level === 'except') return openPicker();
    if (level === current) return;
    if (!(await privacy.save({ [key]: level }))) toast(t('privacy.saveFailed'));
  };
  const chooseOnline = async (online: OnlineLevel) => {
    if (online === choices.online) return;
    if (!(await privacy.save({ online }))) toast(t('privacy.saveFailed'));
  };

  return (
    <Screen>
      <Header title={page.title} />
      <ScrollView>
        <SectionLabel>{page.question}</SectionLabel>
        <Card>
          {page.levels.map((l) => (
            <RadioRow
              key={l}
              label={LEVEL_LABEL[l]}
              sub={l === 'except' && current === 'except' ? t('privacy.contactsExcluded', { count: excluded }) : undefined}
              selected={current === l}
              onPress={() => void choose(l)}
              icon={l === 'except' && current === 'except' ? <ChevronRight size={16} color={colors.textSecondary} /> : undefined}
            />
          ))}
        </Card>

        {key === 'lastSeen' ? (
          <>
            <SectionLabel>{t('privacy.onlineQuestion')}</SectionLabel>
            <Card>
              {(['everyone', 'same'] as OnlineLevel[]).map((o) => (
                <RadioRow key={o} label={ONLINE_LABEL[o]} selected={choices.online === o} onPress={() => void chooseOnline(o)} />
              ))}
            </Card>
          </>
        ) : null}

        {page.note ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 14, lineHeight: 18 }}>{page.note}</AppText>
        ) : null}
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
