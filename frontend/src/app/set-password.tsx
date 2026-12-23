import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { KeyRound, Lock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError, ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useFlightLock } from '@/lib/flightLock';
import { nav } from '@/lib/nav';
import { passwordFormProblem } from '@/lib/passwordForm';
import { useCooldown } from '@/lib/useCooldown';
import { isOtpCode, LIMITS, validatePassword } from '@/lib/validation';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import type { SignInMethods } from '@/services/api/auth';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const errText = (e: unknown, fallback: string) =>
  e instanceof ApiError ? (e.status === 429 ? 'Too many attempts — wait a few minutes and try again.' : e.isNetwork ? 'Can’t reach PingUp — check your connection.' : e.message) : fallback;

/** Settings › Account › Sign-in methods › Set / Change password. */
export default function SetPassword() {
  const { toast } = useApp();
  const lock = useFlightLock();
  const cooldown = useCooldown();
  const [m, setM] = useState<SignInMethods | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [forgot, setForgot] = useState(false);
  const [step, setStep] = useState<'password' | 'code'>('password');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isApiConfigured) return;
    let live = true;
    auth.methods().then(
      (r) => { if (live) { setM(r); setLoadError(null); } },
      (e) => { if (live) setLoadError(errText(e, 'Couldn’t load your account.')); },
    );
    return () => { live = false; };
  }, [attempt]);

  const useCurrent = !!m?.hasPassword && !forgot;
  const title = m?.hasPassword ? 'Change password' : 'Set password';

  const run = (fn: () => Promise<void>, fallback: string) => lock.run(async () => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(errText(e, fallback)); } finally { setBusy(false); }
  });

  const save = async (proof: { currentPassword: string } | { code: string }) => {
    await auth.setPassword(next, proof);
    toast(m?.hasPassword ? 'Password changed' : 'Password set — you can now log in with it');
    nav.back();
  };

  const requestCode = async () => {
    // a code sent a moment ago still works: go straight to entering it
    if (cooldown.left <= 0) {
      const r = await auth.requestPasswordCode();
      cooldown.start(r.resendAfterSeconds);
    }
    setCode('');
    setStep('code');
  };

  const submit = () => {
    const problem = passwordFormProblem({ needsCurrent: useCurrent, current, next, again });
    if (problem) return setError(problem);
    void run(() => (useCurrent ? save({ currentPassword: current }) : requestCode()), useCurrent ? 'Couldn’t save your password.' : 'Couldn’t send the code.');
  };
  const verify = () => {
    if (!isOtpCode(code)) return setError('Enter the 6-digit code from the email');
    void run(() => save({ code }), 'Couldn’t save your password.');
  };

  if (!m) {
    return (
      <Screen>
        <Header title="Password" />
        <View style={{ padding: 24, gap: 12 }}>
          <AppText color={colors.textSecondary}>{!isApiConfigured ? 'Passwords need the PingUp server (demo mode).' : loadError ?? 'Loading…'}</AppText>
          {loadError ? <Button title="Try again" variant="secondary" onPress={() => { setLoadError(null); setAttempt((n) => n + 1); }} /> : null}
        </View>
      </Screen>
    );
  }

  const check = validatePassword(next);
  const type = (set: (t: string) => void) => (t: string) => { set(t); setError(null); };
  const intro = { fontSize: 15, lineHeight: 22 } as const;

  return (
    <Screen>
      <Header title={step === 'code' ? 'Enter code' : title} back={step === 'code' ? () => { setStep('password'); setError(null); } : undefined} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 20, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
          {step === 'code' ? (
            <>
              <AppText style={intro} color={colors.textSecondary}>
                Enter the 6-digit code we emailed to <AppText style={{ fontFamily: fonts.semibold }}>{m.email}</AppText>. Your new password is saved once the code is confirmed.
              </AppText>
              <View style={{ marginTop: 24 }}>
                <Field
                  key="code" label="6-digit code" icon={KeyRound} value={code} onChangeText={type((t) => setCode(t.replace(/\D/g, '').slice(0, 6)))} autoFocus
                  placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6} style={{ letterSpacing: 6, fontSize: 18 }}
                  onSubmitEditing={verify}
                />
              </View>
              <FormError text={error} />
              <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={() => void run(requestCode, 'Couldn’t send the code.')} />
            </>
          ) : (
            <View style={{ gap: 16 }}>
              <AppText style={intro} color={colors.textSecondary}>
                {useCurrent
                  ? 'Enter your current password, then choose a new one. Any other device is signed out.'
                  : `Choose a password. We’ll then email a code to ${m.email} to confirm it’s you.`}
              </AppText>
              {useCurrent ? (
                <View>
                  <Field label="Current password" icon={Lock} value={current} onChangeText={type(setCurrent)} password autoComplete="current-password" autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max} />
                  <Button title="Forgot it? Use an email code" variant="text" onPress={() => { setForgot(true); setError(null); }} />
                </View>
              ) : null}
              <Field
                label="New password" icon={Lock} value={next} onChangeText={type(setNext)} password autoComplete="new-password" textContentType="newPassword"
                autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max}
                hint={(
                  <AppText variant="caption" color={next && !check.ok ? colors.danger : colors.textSecondary} style={{ marginTop: 6 }}>
                    {!next ? `At least ${LIMITS.password.min} characters. Mix upper & lower case, numbers or symbols.` : check.ok ? 'Looks good' : check.reason}
                  </AppText>
                )}
              />
              <Field label="Confirm new password" icon={Lock} value={again} onChangeText={type(setAgain)} password autoComplete="new-password" textContentType="newPassword"
                autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max} returnKeyType="done" onSubmitEditing={submit} />
              <FormError text={error} />
            </View>
          )}
          <View style={{ flex: 1, minHeight: 24 }} />
          <Button
            title={busy ? (step === 'password' && !useCurrent ? 'Sending code…' : 'Saving…') : title}
            onPress={step === 'code' ? verify : submit}
            disabled={busy}
          />
          <BottomInset extra={12} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
