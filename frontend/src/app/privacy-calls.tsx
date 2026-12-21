import React, { useSyncExternalStore } from 'react';
import { ScrollView, View } from 'react-native';
import { BellOff, Info } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, Row, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { contactsStore } from '@/lib/contactsStore';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/**
 * Settings › Privacy › Calls. Silence unknown callers: a call from someone who isn't in your phone's
 * contacts doesn't ring — it shows in Calls as a silenced call and as a quiet notification.
 */
export default function PrivacyCalls() {
  const { state, setSetting } = useApp();
  const contacts = useSyncExternalStore(contactsStore.subscribe, contactsStore.get);
  const noBook = !contacts.book;

  return (
    <Screen>
      <Header title="Calls" />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row icon={BellOff} title="Silence unknown callers" wrap
            subtitle="Calls from unknown numbers will be silenced. They will still be shown in the Calls tab and in your notifications."
            right={<Toggle value={state.settings.silenceUnknown} onChange={(v) => setSetting('silenceUnknown', v)} label="Silence unknown callers" />} />
        </Card>
        {state.settings.silenceUnknown && noBook ? (
          <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 20, marginTop: 14 }}>
            <Info size={18} color={colors.accentText} />
            <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
              PingUp can’t see your contacts yet, so every call would be silenced.{' '}
              <AppText variant="caption" color={colors.accentText} onPress={() => nav.push('/contact-settings')}>Turn on contacts</AppText>
            </AppText>
          </View>
        ) : null}
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
