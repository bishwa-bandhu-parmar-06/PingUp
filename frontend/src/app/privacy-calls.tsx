import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ScrollView, View } from 'react-native';
import { BellOff, Info, ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, Row, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { contactsStore } from '@/lib/contactsStore';
import { setProtectIp, useProtectIp } from '@/lib/ipProtect';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

/** Settings › Privacy › Calls. Silence unknown callers: a call from someone who isn't in your phone's contacts
 *  doesn't ring — it shows in Calls as a silenced call and as a quiet notification. */
export default function PrivacyCalls() {
  const { state, setSetting, callControls, toast } = useApp();
  const protectIp = useProtectIp();
  /** does the server offer a TURN relay? null: not known (checking, or offline) — only a confirmed "no" warns */
  const [relay, setRelay] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void callControls.hasRelay().then((r) => { if (live) setRelay(r); }).catch(() => { if (live) setRelay(null); });
    return () => { live = false; };
  }, [callControls.ready, state.online]); // eslint-disable-line react-hooks/exhaustive-deps
  // offline the choice is still saved; calls check for a relay when they start
  const toggleProtect = (on: boolean) => {
    if (on && relay === false) return toast(t('privacy.relayUnavailableToast'));
    void setProtectIp(on);
  };
  const contacts = useSyncExternalStore(contactsStore.subscribe, contactsStore.get);
  const noBook = !contacts.book;

  return (
    <Screen>
      <Header title={t('common.calls')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row icon={BellOff} title={t('privacy.silenceUnknown')} wrap
            subtitle={t('privacy.silenceUnknownSub')}
            right={<Toggle value={state.settings.silenceUnknown} onChange={(v) => setSetting('silenceUnknown', v)} label={t('privacy.silenceUnknown')} />} />
        </Card>
        <Card>
          <Row icon={ShieldCheck} title={t('privacy.protectIp')} wrap
            subtitle={relay === false
              ? t('privacy.protectIpUnavailable')
              : t('privacy.protectIpSub')}
            right={<Toggle value={protectIp} onChange={toggleProtect} label={t('privacy.protectIp')} />} />
        </Card>
        {protectIp && relay === false ? (
          <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 20, marginTop: 14 }}>
            <Info size={18} color={colors.accentText} />
            <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
              {t('privacy.protectIpNoRelayNote')}
            </AppText>
          </View>
        ) : null}
        {state.settings.silenceUnknown && noBook ? (
          <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 20, marginTop: 14 }}>
            <Info size={18} color={colors.accentText} />
            <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
              {t('privacy.noContactsNote')}{' '}
              <AppText variant="caption" color={colors.accentText} onPress={() => nav.push('/contact-settings')}>{t('privacy.turnOnContacts')}</AppText>
            </AppText>
          </View>
        ) : null}
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
