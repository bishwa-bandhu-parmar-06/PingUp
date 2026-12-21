import React, { useCallback, useState } from 'react';
import { ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ChevronRight, Star } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow, Row, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';
import type { StatusAudience } from '@/store/live';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/**
 * Settings › Privacy › Status (also Updates › 🔒): who sees my status updates — My contacts, My contacts
 * except…, Only share with… (the lists are edited in the same picker the status composer uses), plus
 * Close friends.
 */
export default function StatusPrivacy() {
  const { getStatusAudience, setStatusAudience, toast } = useApp();
  const [a, setA] = useState<StatusAudience | null>(null);

  useFocusEffect(useCallback(() => {
    let live = true;
    void getStatusAudience().then((r) => { if (live) setA(r); });
    return () => { live = false; };
  }, [getStatusAudience]));

  const choose = async (audience: StatusAudience['audience']) => {
    if (!a) return toast('Status privacy needs a connection — try again');
    // a list choice with nobody in it yet: pick first (the picker saves it and switches to it)
    if (audience !== 'contacts' && !a[audience].length) return nav.push({ pathname: '/status-audience', params: { kind: audience } });
    if (audience === a.audience) return;
    const r = await setStatusAudience({ audience });
    if (r) setA(r);
  };
  const count = (k: 'except' | 'only') => (a ? `${a[k].length} ${k === 'except' ? 'excluded' : 'included'}` : undefined);
  const edit = <ChevronRight size={16} color={colors.textSecondary} />;

  return (
    <Screen>
      <Header title="Status privacy" />
      <ScrollView>
        <SectionLabel>Who can see my status updates</SectionLabel>
        <Card>
          <RadioRow label="My contacts" selected={a?.audience === 'contacts'} onPress={() => void choose('contacts')} />
          <RadioRow label="My contacts except…" sub={a?.audience === 'except' ? count('except') : undefined} selected={a?.audience === 'except'}
            onPress={() => (a?.audience === 'except' ? nav.push({ pathname: '/status-audience', params: { kind: 'except' } }) : void choose('except'))}
            icon={a?.audience === 'except' ? edit : undefined} />
          <RadioRow label="Only share with…" sub={a?.audience === 'only' ? count('only') : undefined} selected={a?.audience === 'only'}
            onPress={() => (a?.audience === 'only' ? nav.push({ pathname: '/status-audience', params: { kind: 'only' } }) : void choose('only'))}
            icon={a?.audience === 'only' ? edit : undefined} />
        </Card>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
          Changes to your privacy settings won’t affect status updates that you’ve sent already.
        </AppText>
        <Card style={{ marginTop: 16 }}>
          <Row icon={Star} title="Close friends" subtitle="Who sees the statuses you share with Close friends" right={edit} onPress={() => nav.push('/close-friends')} />
        </Card>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
