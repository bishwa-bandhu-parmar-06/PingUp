import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { useContactsAccess } from '@/components/ContactsAccess';
import { Button, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet } from '@/components/Sheets';
import { useContacts } from '@/lib/useContacts';
import { nav } from '@/lib/nav';
import { isOffline, offlineMessage, requireOnline } from '@/lib/connectivity';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

const rowStyle = { paddingHorizontal: 24, paddingVertical: 16 } as const;
const pressBg = ({ pressed }: { pressed: boolean }) => ({ backgroundColor: pressed ? colors.pressed : 'transparent' });

/** Select contact › ⋮ › Contact settings (WhatsApp's "Contacts" page): Blocked accounts, and the PingUp contacts
 *  switch. */
export default function ContactSettings() {
  const { state, toast } = useApp();
  const contacts = useContacts();
  const { enabled, syncing, setSyncEnabled, refresh } = contacts;
  const [learnMore, setLearnMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const access = useContactsAccess();

  const toggle = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (!on) {
        await setSyncEnabled(false);
        return toast(t('privacy.syncOff'));
      }
      if (!state.live) return toast(t('privacy.contactsNeedServer'));
      // contacts access first: refused → the switch stays off instead of claiming a sync that can't run
      if (!(await access.request())) return;
      await setSyncEnabled(true);
      if (!requireOnline()) return;
      const r = await refresh();
      toast(r.onPingUp.length ? t('privacy.contactsOnPingUp', { count: r.onPingUp.length }) : t('privacy.noneOnPingUp'));
    } catch {
      toast(isOffline() ? offlineMessage() : t('privacy.contactsRefreshFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title={t('privacy.contacts')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8, flexGrow: 1 }}>
        <Pressable onPress={() => nav.push('/blocked')} accessibilityRole="button" accessibilityLabel={t('privacy.blockedA11y', { count: state.blocked.length })} style={(s) => [rowStyle, pressBg(s)]}>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>{t('privacy.blockedTitle')}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 4, fontSize: 14 }}>{String(state.blocked.length)}</AppText>
        </Pressable>

        <View style={[rowStyle, { flexDirection: 'row', gap: 16, alignItems: 'flex-start' }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>{t('privacy.pingupContacts')}</AppText>
            <AppText color={colors.textSecondary} style={{ marginTop: 4, fontSize: 14, lineHeight: 20 }}>
              {syncing ? t('privacy.findingFriends') : `${t('privacy.contactsSyncSub')} `}
              {syncing ? null : (
                <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold, fontSize: 14 }} onPress={() => setLearnMore(true)} accessibilityRole="link">
                  {t('common.learnMore')}
                </AppText>
              )}
            </AppText>
          </View>
          <View style={{ paddingTop: 4, opacity: busy ? 0.5 : 1 }}>
            <Toggle value={enabled} onChange={(v) => void toggle(v)} label={t('privacy.pingupContacts')} />
          </View>
        </View>
        <BottomInset extra={24} />
      </ScrollView>

      <BottomSheet visible={learnMore} onClose={() => setLearnMore(false)} title={t('privacy.howContacts')}>
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <ShieldCheck size={22} color={colors.accentText} />
            <AppText style={{ flex: 1, fontSize: 15, lineHeight: 21 }}>
              {t('privacy.contactsHash')}
            </AppText>
          </View>
          <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>
            {t('privacy.contactsOffNote')}
          </AppText>
          <Button title={t('common.ok')} onPress={() => setLearnMore(false)} />
        </View>
      </BottomSheet>
      {access.sheets}
    </Screen>
  );
}
