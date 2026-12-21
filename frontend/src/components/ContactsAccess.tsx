import React, { useState } from 'react';
import { View } from 'react-native';
import { Settings as SettingsIcon, ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button } from '@/components/Controls';
import { BottomSheet } from '@/components/Sheets';
import { useContacts } from '@/lib/useContacts';
import { colors } from '@/theme';

/**
 * Play Store / DPDP contacts flow, shared by Select contact and Contact settings: PingUp explains first,
 * asks Android only after the user agrees, and sends them to Settings when Android won't ask again.
 * `request()` resolves true once access is granted.
 */
export function useContactsAccess(opts: { onDeclined?: () => void } = {}) {
  const contacts = useContacts();
  const [disclosure, setDisclosure] = useState<((ok: boolean) => void) | null>(null);
  const [settingsPrompt, setSettingsPrompt] = useState(false);

  const request = async (): Promise<boolean> => {
    const p = await contacts.check();
    if (p === 'granted') return true;
    if (p === 'denied') { setSettingsPrompt(true); return false; }
    return new Promise<boolean>((resolve) => setDisclosure(() => resolve));
  };
  const answer = async (agree: boolean) => {
    const done = disclosure;
    setDisclosure(null);
    if (!agree) { done?.(false); opts.onDeclined?.(); return; }
    const p = await contacts.ask();
    if (p === 'denied') setSettingsPrompt(true);
    else if (p !== 'granted') opts.onDeclined?.();
    done?.(p === 'granted');
  };

  const sheets = (
    <>
      <BottomSheet visible={!!disclosure} onClose={() => void answer(false)} title="Find friends on PingUp">
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <ShieldCheck size={22} color={colors.accentText} />
            <AppText style={{ flex: 1, fontSize: 15, lineHeight: 21 }}>
              PingUp reads your contacts only to find friends already on PingUp. Your address book is never stored on our servers.
            </AppText>
          </View>
          <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>
            Numbers are turned into anonymous codes (SHA-256 hashes) on your phone before anything is sent. Names, emails and photos never leave your phone. You can turn off access anytime in your phone’s settings.
          </AppText>
          <Button title="Continue" onPress={() => void answer(true)} />
          <Button title="Not now" variant="text" onPress={() => void answer(false)} />
        </View>
      </BottomSheet>

      <BottomSheet visible={settingsPrompt} onClose={() => setSettingsPrompt(false)} title="Allow contacts in Settings">
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}>
          <AppText style={{ fontSize: 15, lineHeight: 21 }}>
            Android won’t ask again. To find friends on PingUp, open Settings › Permissions › Contacts and choose Allow.
          </AppText>
          <Button title="Open settings" icon={SettingsIcon} onPress={() => { setSettingsPrompt(false); contacts.openSettings(); }} />
          <Button title="Not now" variant="text" onPress={() => setSettingsPrompt(false)} />
        </View>
      </BottomSheet>
    </>
  );
  return { request, sheets, showDisclosure: () => void request() };
}
