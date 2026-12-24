import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable } from 'react-native';
import { Fingerprint } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { useAfterGoogleSignIn } from '@/components/GoogleSignIn';
import { t } from '@/i18n';
import { useFlightLock } from '@/lib/flightLock';
import { isPasskeyCancel, passkeyErrorCode, passkeysEnabled, signInWithPasskey } from '@/lib/passkeys';
import { openTwoStepIfRequired } from '@/lib/twoStep';
import { ApiError } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** "Sign in with a passkey" on Log in; hidden unless the phone and the server both support passkeys. */
export function PasskeySignInButton() {
  const { toast } = useApp();
  const after = useAfterGoogleSignIn();
  const lock = useFlightLock();
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void passkeysEnabled().then(setShown); }, []);
  if (!shown) return null;

  const go = () => lock.run(async () => {
    setBusy(true);
    try {
      after(await signInWithPasskey());
    } catch (e) {
      if (openTwoStepIfRequired(e) || isPasskeyCancel(e)) return;
      if (passkeyErrorCode(e) === 'NO_CREDENTIAL') toast(t('accountExtras.noPasskey'));
      else toast(e instanceof ApiError ? e.message : t('accountExtras.passkeySignInFailed'));
    } finally {
      setBusy(false);
    }
  });

  return (
    <Pressable
      onPress={go}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={t('accountExtras.signInWithPasskey')}
      accessibilityState={{ busy }}
      style={({ pressed }) => ({
        height: 52, borderRadius: 26, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 12,
        backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.borderStrong,
      })}
    >
      {busy ? <ActivityIndicator color={colors.text} /> : <Fingerprint size={20} color={colors.text} />}
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }}>{busy ? t('auth.signingIn') : t('accountExtras.signInWithPasskey')}</AppText>
    </Pressable>
  );
}
