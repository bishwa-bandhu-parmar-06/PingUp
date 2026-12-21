import React from 'react';
import { ScrollView, View } from 'react-native';
import { Network, ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, Row, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { colors } from '@/theme';

/** Settings › Storage and data › Proxy. PingUp connects directly; a proxy isn't needed or supported yet. */
export default function ProxySettings() {
  return (
    <Screen>
      <Header title="Proxy" />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row icon={Network} title="Use proxy" subtitle="Not available yet" right={<View pointerEvents="none" style={{ opacity: 0.45 }}><Toggle value={false} onChange={() => undefined} label="Use proxy" /></View>} />
        </Card>
        <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 20, marginTop: 16 }}>
          <ShieldCheck size={18} color={colors.accentText} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            PingUp connects to its servers directly over an encrypted connection, and your messages are end-to-end encrypted. You don’t need a proxy to use PingUp.
          </AppText>
        </View>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
