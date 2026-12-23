import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError } from '@/components/AuthBits';
import { DocLink } from '@/components/LegalText';
import { Button, Checkbox } from '@/components/Controls';
import { Logo } from '@/components/Logo';
import { BottomInset, Screen } from '@/components/Screen';
import { useFlightLock } from '@/lib/flightLock';
import { complianceApi, LEGAL_MIN_AGE, LEGAL_VERSION } from '@/lib/legal';
import { nav } from '@/lib/nav';
import { useOnboardingBack } from '@/lib/onboardingBack';
import { privacy } from '@/lib/privacySettings';
import { api, ApiError, auth, isApiConfigured } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const legal = complianceApi(api);

/** Consent gate (DPDP Act s.6): shown after a first Google sign-in (which skips the signup form) and to existing
 *  accounts when the Terms / Privacy Policy change. */
export default function Consent() {
  const { state, toast, setNeedsConsent } = useApp();
  const [terms, setTerms] = useState(false);
  const [age, setAge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useFlightLock();
  useOnboardingBack(); // nothing opens until the terms are accepted: back leaves the app

  const accept = () => lock.run(async () => {
    if (!terms || !age || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (isApiConfigured) await legal.recordConsent();
      setNeedsConsent(false);
      nav.replace(state.needsMobileSetup ? '/complete-profile' : '/chats');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Couldn’t save — try again.');
    } finally {
      setBusy(false);
    }
  });

  const logOut = () => {
    disconnectSocket();
    if (isApiConfigured) void auth.logout();
    // like Settings › Log out: this account's privacy choices don't carry over to the next sign-in
    privacy.reset();
    setNeedsConsent(false);
    toast('You need to accept the terms to use PingUp');
    router.replace('/login');
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingTop: 28 }}>
        <Logo size={54} />
        <AppText variant="h1" style={{ marginTop: 32 }}>Before you continue</AppText>
        <AppText color={colors.textSecondary} style={{ marginTop: 8, lineHeight: 22 }}>
          Please review and accept PingUp’s terms. You can read them any time in Settings › Help.
        </AppText>

        <View style={{ flexDirection: 'row', gap: 10, marginTop: 24, padding: 14, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          <ShieldCheck size={18} color={colors.accentText} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            Your messages are end-to-end encrypted and stored only on your phone. We use your email, name, username, mobile number and photo to run your account — never for ads. You can withdraw consent by deleting your account.
          </AppText>
        </View>

        <Pressable onPress={() => setTerms((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: terms }} style={{ flexDirection: 'row', gap: 12, marginTop: 24, alignItems: 'flex-start' }}>
          <Checkbox value={terms} onChange={setTerms} />
          <AppText style={{ flex: 1, fontSize: 13.5, lineHeight: 19 }} color={colors.textSecondary}>
            I agree to the <DocLink doc="terms">Terms of Service</DocLink>, <DocLink doc="guidelines">Community Guidelines</DocLink> and <DocLink doc="privacy">Privacy Policy</DocLink>
          </AppText>
        </Pressable>
        <Pressable onPress={() => setAge((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: age }} style={{ flexDirection: 'row', gap: 12, marginTop: 14, alignItems: 'flex-start' }}>
          <Checkbox value={age} onChange={setAge} />
          <AppText style={{ flex: 1, fontSize: 13.5, lineHeight: 19 }} color={colors.textSecondary}>I confirm I am {LEGAL_MIN_AGE} years of age or older</AppText>
        </Pressable>
        <FormError text={error} />

        <View style={{ flex: 1 }} />
        <Button title={busy ? 'Saving…' : 'Agree and continue'} disabled={!terms || !age || busy} onPress={accept} style={{ marginTop: 28 }} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 14 }}>
          <Pressable onPress={logOut} hitSlop={8} accessibilityRole="button"><AppText variant="label" color={colors.textSecondary}>Log out</AppText></Pressable>
          {isApiConfigured ? <Pressable onPress={() => nav.push('/delete-account')} hitSlop={8} accessibilityRole="button"><AppText variant="label" color={colors.danger}>Delete my account</AppText></Pressable> : null}
        </View>
        <AppText variant="caption" color={colors.textTertiary} style={{ textAlign: 'center', marginTop: 14 }}>Version {LEGAL_VERSION}</AppText>
        <BottomInset extra={16} />
      </ScrollView>
    </Screen>
  );
}
