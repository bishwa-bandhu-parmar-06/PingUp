import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Archive, ChevronRight, Star } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow, Row, SectionLabel, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { LoadError } from '@/components/LoadError';
import { BottomInset, Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';
import { archiveEnabled, setArchiveEnabled } from '@/lib/statusArchiveStore';
import type { StatusAudience } from '@/store/live';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

/** Settings › Privacy › Status: who sees my status updates, plus Close friends. */
export default function StatusPrivacy() {
  const { state, getStatusAudience, setStatusAudience, toast } = useApp();
  const [a, setA] = useState<StatusAudience | null>(null);
  const [failed, setFailed] = useState(false);
  const [archiveOn, setArchiveOn] = useState(true);
  useEffect(() => { void archiveEnabled().then(setArchiveOn).catch(() => undefined); }, []);
  const toggleArchive = (v: boolean) => {
    setArchiveOn(v);
    void setArchiveEnabled(v).catch(() => { setArchiveOn(!v); toast(t('privacy.settingChangeFailed')); });
  };

  const load = useCallback(() => {
    let live = true;
    // a failed refresh keeps what was already shown
    void getStatusAudience().then((r) => { if (!live) return; setFailed(!r); if (r) setA(r); });
    return () => { live = false; };
  }, [getStatusAudience]);
  useFocusEffect(load);

  const choose = async (audience: StatusAudience['audience']) => {
    if (!a) return toast(t('privacy.statusNeedsConnection'));
    // a list choice with nobody in it yet: pick first (the picker saves it and switches to it)
    if (audience !== 'contacts' && !a[audience].length) return nav.push({ pathname: '/status-audience', params: { kind: audience } });
    if (audience === a.audience) return;
    const r = await setStatusAudience({ audience });
    if (r) setA(r);
  };
  const count = (k: 'except' | 'only') => (a ? t(k === 'except' ? 'privacy.nExcluded' : 'privacy.nIncluded', { count: a[k].length }) : undefined);
  const edit = <ChevronRight size={16} color={colors.textSecondary} />;

  return (
    <Screen>
      <Header title={t('privacy.statusPrivacy')} />
      <ScrollView>
        <SectionLabel>{t('privacy.statusWho')}</SectionLabel>
        {failed && !a && state.live ? <LoadError compact onRetry={load} /> : null}
        <Card>
          <RadioRow label={t('privacy.levelContacts')} selected={a?.audience === 'contacts'} onPress={() => void choose('contacts')} />
          <RadioRow label={t('privacy.levelExcept')} sub={a?.audience === 'except' ? count('except') : undefined} selected={a?.audience === 'except'}
            onPress={() => (a?.audience === 'except' ? nav.push({ pathname: '/status-audience', params: { kind: 'except' } }) : void choose('except'))}
            icon={a?.audience === 'except' ? edit : undefined} />
          <RadioRow label={t('privacy.statusOnly')} sub={a?.audience === 'only' ? count('only') : undefined} selected={a?.audience === 'only'}
            onPress={() => (a?.audience === 'only' ? nav.push({ pathname: '/status-audience', params: { kind: 'only' } }) : void choose('only'))}
            icon={a?.audience === 'only' ? edit : undefined} />
        </Card>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
          {t('privacy.statusChangesNote')}
        </AppText>
        <Card style={{ marginTop: 16 }}>
          <Row icon={Star} title={t('privacy.closeFriends')} subtitle={t('privacy.closeFriendsSub')} right={edit} onPress={() => nav.push('/close-friends')} />
        </Card>
        <SectionLabel>{t('privacy.archive')}</SectionLabel>
        <Card>
          <Row icon={Archive} title={t('privacy.saveToArchive')} subtitle={t('privacy.saveToArchiveSub')}
            right={<Toggle value={archiveOn} onChange={toggleArchive} label={t('privacy.saveToArchive')} />} />
          <Row icon={Archive} title={t('privacy.statusArchive')} right={edit} onPress={() => nav.push('/status-archive')} />
        </Card>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
          {t('privacy.archiveNote')}
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
