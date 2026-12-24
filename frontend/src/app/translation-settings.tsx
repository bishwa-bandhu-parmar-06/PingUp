import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView } from 'react-native';
import { Download, Languages, ShieldCheck, Trash2 } from 'lucide-react-native';
import { Card, EmptyState, Row, SectionLabel } from '@/components/Controls';
import { FooterNotice } from '@/components/FooterNotice';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ChoiceDialog, ConfirmDialog } from '@/components/Sheets';
import { LOCALES } from '@/i18n/locales';
import { t } from '@/i18n';
import { currentNetwork } from '@/lib/dataSettings';
import { MODEL_MB } from '@/lib/language/languageCore';
import { canTranslate, deleteModel, downloadedModels, downloadModels, languageName, translatableLanguages } from '@/lib/language/translate';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/** Settings › Chats › Translation: the language models on this phone (translation never leaves the phone). */
export default function TranslationSettings() {
  const { toast } = useApp();
  const [have, setHave] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(() => void downloadedModels().then((l) => { setFailed(false); setHave(l.filter((x) => x !== 'en')); }, () => setFailed(true)), []);
  useEffect(reload, [reload]);

  if (!canTranslate()) {
    return (
      <Screen>
        <Header title={t('features.translation')} />
        <EmptyState icon={Languages} title={t('features.translateNotInBuild')} sub={t('features.updateApp')} />
      </Screen>
    );
  }
  const offered = translatableLanguages();
  // PingUp's own languages first, then nothing else: the list stays short
  const addable = LOCALES.filter((l) => l !== 'en' && offered.includes(l) && !have?.includes(l));
  const onWifi = currentNetwork() === 'wifi';

  const download = async (lang: string, wifiOnly: boolean) => {
    setAsk(null);
    setBusy(lang);
    if (wifiOnly && !onWifi) toast(t('features.downloadWaitWifi'));
    const ok = await downloadModels([lang], wifiOnly);
    setBusy(null);
    toast(ok ? t('features.modelReady', { lang: languageName(lang) }) : t('features.downloadFailed'));
    reload();
  };

  return (
    <Screen>
      <Header title={t('features.translation')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <SectionLabel>{t('features.downloadedLangs')}</SectionLabel>
        <Card>
          <Row icon={Languages} title={languageName('en')} subtitle={t('features.builtIn')} />
          {have === null && failed ? <Row title={t('errors.modelsLoadFailed')} subtitle={t('common.retry')} onPress={() => { setFailed(false); reload(); }} /> : null}
          {have === null && !failed ? <Row title={t('common.loading')} right={<ActivityIndicator color={colors.accentText} />} /> : null}
          {have?.map((l) => (
            <Row key={l} icon={Languages} title={languageName(l)} subtitle={t('features.aboutMb', { mb: MODEL_MB })}
              right={<IconButton icon={Trash2} label={t('features.deleteLang', { lang: languageName(l) })} onPress={() => setRemove(l)} />} />
          ))}
        </Card>
        {addable.length ? (
          <>
            <SectionLabel>{t('features.addLangs')}</SectionLabel>
            <Card>
              {addable.map((l) => (
                <Row key={l} icon={Download} title={languageName(l)} subtitle={t('features.aboutMb', { mb: MODEL_MB })}
                  right={busy === l ? <ActivityIndicator color={colors.accentText} /> : undefined}
                  onPress={busy ? undefined : () => setAsk(l)} />
              ))}
            </Card>
          </>
        ) : null}
        <FooterNotice icon={ShieldCheck} text={t('features.translationPrivacy')} style={{ paddingTop: 20, paddingHorizontal: 24 }} />
        <BottomInset extra={24} />
      </ScrollView>
      <ChoiceDialog
        visible={!!ask}
        title={ask ? t('features.modelTitle', { langs: languageName(ask) }) : ''}
        message={t('features.modelBody', { mb: MODEL_MB })}
        onCancel={() => setAsk(null)}
        choices={ask ? [
          { label: onWifi ? t('common.download') : t('features.downloadWifi'), onPress: () => void download(ask, true) },
          ...(onWifi ? [] : [{ label: t('features.downloadNow'), onPress: () => void download(ask, false) }]),
          { label: t('common.cancel'), onPress: () => setAsk(null) },
        ] : []}
      />
      <ConfirmDialog
        visible={!!remove}
        title={remove ? t('features.deleteLang', { lang: languageName(remove) }) : ''}
        message={t('features.deleteLangBody')}
        confirmLabel={t('common.delete')}
        onCancel={() => setRemove(null)}
        onConfirm={() => { const l = remove!; setRemove(null); void deleteModel(l).then(reload); }}
      />
    </Screen>
  );
}
