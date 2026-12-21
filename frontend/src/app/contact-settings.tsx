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
import { isOffline, OFFLINE_MESSAGE, requireOnline } from '@/lib/connectivity';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const rowStyle = { paddingHorizontal: 24, paddingVertical: 16 } as const;
const pressBg = ({ pressed }: { pressed: boolean }) => ({ backgroundColor: pressed ? 'rgba(255,255,255,0.04)' : 'transparent' });

/**
 * Select contact › ⋮ › Contact settings (WhatsApp's "Contacts" page): Blocked accounts, and the
 * PingUp contacts switch. Unlike WhatsApp, PingUp never keeps your contacts on its servers — the switch
 * only decides whether this phone checks its address book (as anonymous hashes) to find friends.
 */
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
        return toast('PingUp contacts turned off — the synced list was removed from this phone');
      }
      if (!state.live) return toast('Contacts need the PingUp server');
      await setSyncEnabled(true);
      if (!(await access.request())) return;
      if (!requireOnline()) return;
      const r = await refresh();
      toast(r.onPingUp.length ? `${r.onPingUp.length} of your contacts ${r.onPingUp.length === 1 ? 'is' : 'are'} on PingUp` : 'None of your contacts are on PingUp yet — invite them!');
    } catch {
      toast(isOffline() ? OFFLINE_MESSAGE : 'Couldn’t refresh contacts — try again');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title="Contacts" />
      <ScrollView contentContainerStyle={{ paddingTop: 8, flexGrow: 1 }}>
        <Pressable onPress={() => nav.push('/blocked')} accessibilityRole="button" accessibilityLabel={`Blocked accounts, ${state.blocked.length}`} style={(s) => [rowStyle, pressBg(s)]}>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>Blocked accounts</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 4, fontSize: 14 }}>{String(state.blocked.length)}</AppText>
        </Pressable>

        <View style={[rowStyle, { flexDirection: 'row', gap: 16, alignItems: 'flex-start' }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }}>PingUp contacts</AppText>
            <AppText color={colors.textSecondary} style={{ marginTop: 4, fontSize: 14, lineHeight: 20 }}>
              {syncing ? 'Finding your friends on PingUp…' : 'Show which of your phone contacts are on PingUp. Your address book is never stored on our servers. '}
              {syncing ? null : (
                <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold, fontSize: 14 }} onPress={() => setLearnMore(true)} accessibilityRole="link">
                  Learn more
                </AppText>
              )}
            </AppText>
          </View>
          <View style={{ paddingTop: 4, opacity: busy ? 0.5 : 1 }}>
            <Toggle value={enabled} onChange={(v) => void toggle(v)} label="PingUp contacts" />
          </View>
        </View>
        <BottomInset extra={24} />
      </ScrollView>

      <BottomSheet visible={learnMore} onClose={() => setLearnMore(false)} title="How PingUp uses your contacts">
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <ShieldCheck size={22} color={colors.accentText} />
            <AppText style={{ flex: 1, fontSize: 15, lineHeight: 21 }}>
              When this is on, your phone turns each number into an anonymous code (a SHA-256 hash) and asks PingUp which codes belong to PingUp users. Names, emails and photos never leave your phone, and nothing is stored on our servers.
            </AppText>
          </View>
          <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>
            Turning it off removes the synced list from this phone and stops checking your address book. You can still find people by name, @username or mobile number.
          </AppText>
          <Button title="OK" onPress={() => setLearnMore(false)} />
        </View>
      </BottomSheet>
      {access.sheets}
    </Screen>
  );
}
