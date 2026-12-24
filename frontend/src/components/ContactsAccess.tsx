import React, { useState } from 'react';
import { View } from 'react-native';
import { Settings as SettingsIcon, ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button } from '@/components/Controls';
import { BottomSheet } from '@/components/Sheets';
import { useContacts } from '@/lib/useContacts';
import { t } from '@/i18n';
import { colors } from '@/theme';

/** Contacts permission flow: PingUp explains first, asks Android only after the user agrees, then falls back to
 *  Settings. */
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
      <BottomSheet visible={!!disclosure} onClose={() => void answer(false)} title={t('onboarding.findFriendsTitle')}>
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <ShieldCheck size={22} color={colors.accentText} />
            <AppText style={{ flex: 1, fontSize: 15, lineHeight: 21 }}>
              {t('onboarding.contactsReadBody')}
            </AppText>
          </View>
          <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>
            {t('onboarding.contactsHashBody')}
          </AppText>
          <Button title={t('common.continue')} onPress={() => void answer(true)} />
          <Button title={t('common.notNow')} variant="text" onPress={() => void answer(false)} />
        </View>
      </BottomSheet>

      <BottomSheet visible={settingsPrompt} onClose={() => setSettingsPrompt(false)} title={t('onboarding.allowContactsTitle')}>
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}>
          <AppText style={{ fontSize: 15, lineHeight: 21 }}>
            {t('onboarding.androidWontAsk')}
          </AppText>
          <Button title={t('onboarding.openSettings')} icon={SettingsIcon} onPress={() => { setSettingsPrompt(false); contacts.openSettings(); }} />
          <Button title={t('common.notNow')} variant="text" onPress={() => setSettingsPrompt(false)} />
        </View>
      </BottomSheet>
    </>
  );
  return { request, sheets };
}
