import React from 'react';
import { ScrollView, View } from 'react-native';
import { AppText } from '@/components/AppText';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';
import { colors, fonts } from '@/theme';

const PARAS = [
  'Scheduled calls aren’t listed anywhere public. People can only find yours if you invite them or share its call link with them.',
  'So guests can see what they’re invited to, the event details are kept on the PingUp server: the name, description, date and time, cover picture, call type, whether you approve each person, and who’s invited and whether they’re going. Your guests can see these details too.',
  'The call itself works like any other PingUp call: the audio and video go straight between phones, and the server only helps the phones find each other. Calls aren’t recorded unless someone in the call chooses to — and everyone is told first.',
  'Anyone with PingUp who has the link can open it. Turn on “Require approval to join call” so you let each person in yourself, and delete the link or cancel the event if it was shared with the wrong people.',
  'Calls can have up to 4 people.',
];

/** "Learn more" from Create event: what scheduling shares, and with whom. */
export default function EventPrivacy() {
  return (
    <Screen>
      <Header title="Help article" />
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 16 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 24 }}>About safety and privacy when scheduling calls</AppText>
        <View style={{ padding: 14, borderRadius: 12, backgroundColor: colors.raised }}>
          <AppText color={colors.textSecondary}>Scheduled calls and call links are new in PingUp. Keep the app updated to get the latest improvements.</AppText>
        </View>
        {PARAS.map((p) => <AppText key={p} color={colors.textSecondary} style={{ fontSize: 16, lineHeight: 24 }}>{p}</AppText>)}
      </ScrollView>
    </Screen>
  );
}
