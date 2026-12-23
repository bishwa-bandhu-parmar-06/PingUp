import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { KeyRound, Lock, ShieldAlert } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError, ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { useAfterGoogleSignIn } from '@/components/GoogleSignIn';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { LOGIN_MISMATCH_MESSAGE, loginLockedMessage } from '@/lib/authMessages';
import { useFlightLock } from '@/lib/flightLock';
import { clearPendingGoogleLink, getPendingGoogleLink } from '@/lib/googleLink';
import { nav } from '@/lib/nav';
import { useOnboardingBack } from '@/lib/onboardingBack';
import { useCooldown } from '@/lib/useCooldown';
import { isOtpCode, LIMITS } from '@/lib/validation';
import { ApiError, auth } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/** "Continue with Google" matched an existing PingUp account whose email was never verified. */
/** ← / Android back: forget the pending Google token and return to Log in. */
const cancel = () => { clearPendingGoogleLink(); nav.replace('/login'); };

export default function GoogleLink() {
  const pending = getPendingGoogleLink();
  const { toast } = useApp();
  const after = useAfterGoogleSignIn();
  const [mode, setMode] = useState<'password' | 'code'>(pending?.hasPassword ? 'password' : 'code');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useFlightLock();
  const cooldown = useCooldown();

  useEffect(() => {
    if (!pending) nav.replace('/login');
  }, [pending]);
  // hardware back = the ← arrow: forget the pending Google token, back to Log in
  useOnboardingBack(true, cancel);
  if (!pending) return null;

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.isNetwork) toast(e.message);
    else if (e instanceof ApiError && e.status === 429) setError(loginLockedMessage(e));
    else if (e instanceof ApiError && e.code === 'invalid_credentials') setError(LOGIN_MISMATCH_MESSAGE);
    else if (e instanceof ApiError && e.code === 'invalid_code') setError('That code is wrong or has expired.');
    else if (e instanceof ApiError && (e.code === 'invalid_google_token' || e.status === 401)) {
      clearPendingGoogleLink();
      toast('Your Google sign-in expired — tap Continue with Google again.');
      nav.replace('/login');
    } else setError(e instanceof ApiError ? e.message : 'Couldn’t link Google — try again.');
  };

  const sendCode = () => lock.run(async () => {
    if (busy || cooldown.left > 0) return;
    setBusy(true);
    setError(null);
    try {
      const r = await auth.requestGoogleLinkCode(pending.idToken);
      setCodeSent(true);
      cooldown.start(r.resendAfterSeconds);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  });

  const link = () => lock.run(async () => {
    if (busy) return;
    if (mode === 'password' ? !password : !isOtpCode(code)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await auth.linkGoogle(pending.idToken, mode === 'password' ? { password } : { code });
      clearPendingGoogleLink();
      setPassword('');
      after(r);
    } catch (e) {
      setCode('');
      fail(e);
    } finally {
      setBusy(false);
    }
  });

  return (
    <Screen>
      <Header flat back={cancel} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 16 }} keyboardShouldPersistTaps="handled">
          <AppText variant="h1">Confirm it’s your account</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8, lineHeight: 21 }}>
            A PingUp account already uses {pending.email}, but that email was never verified. To keep it safe, confirm it’s yours before we link Google.
          </AppText>

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 20, padding: 14, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
            <ShieldAlert size={18} color={colors.accentText} />
            <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
              {mode === 'code'
                ? 'Confirming with an emailed code removes any password set on this account and signs out its other devices. You can set a new password later in Settings.'
                : 'Enter the password you use for this PingUp account.'}
            </AppText>
          </View>

          {mode === 'password' ? (
            <View style={{ marginTop: 24 }}>
              <Field
                label="Account password" icon={Lock} value={password} onChangeText={(t) => { setPassword(t); setError(null); }} password
                autoComplete="current-password" textContentType="password" autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max}
                returnKeyType="go" onSubmitEditing={link} autoFocus
              />
              <FormError text={error} />
              <Button title={busy ? 'Linking…' : 'Link Google & log in'} disabled={!password || busy} onPress={link} style={{ marginTop: 22 }} />
              <Button title="Email me a code instead" variant="text" onPress={() => { setMode('code'); setError(null); }} style={{ marginTop: 6 }} />
            </View>
          ) : !codeSent ? (
            <View style={{ marginTop: 24 }}>
              <FormError text={error} />
              <Button title={busy ? 'Sending…' : `Email a code to ${pending.email}`} disabled={busy || cooldown.left > 0} onPress={sendCode} />
              {pending.hasPassword ? <Button title="Use the password instead" variant="text" onPress={() => { setMode('password'); setError(null); }} style={{ marginTop: 6 }} /> : null}
            </View>
          ) : (
            <View style={{ marginTop: 24 }}>
              <Field
                label="6-digit code" icon={KeyRound} value={code} onChangeText={(t) => { setCode(t.replace(/\D/g, '').slice(0, 6)); setError(null); }}
                placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6}
                returnKeyType="go" onSubmitEditing={link} autoFocus style={{ letterSpacing: 6, fontSize: 18 }}
              />
              <FormError text={error} />
              <Button title={busy ? 'Linking…' : 'Link Google & log in'} disabled={!isOtpCode(code) || busy} onPress={link} style={{ marginTop: 22 }} />
              <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={sendCode} />
            </View>
          )}
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
