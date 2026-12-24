import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { KeyRound, Lock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError, ResendRow, fillParts } from '@/components/AuthBits';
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
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

const errText = (e: unknown, fallback: string) =>
  e instanceof ApiError ? (e.status === 429 ? t('auth.tooManyAttempts') : e.isNetwork ? t('auth.cantReachPingUp') : e.message) : fallback;

/** Settings › Account › Sign-in methods › Set / Change password. */
export default function SetPassword() {
  const { toast } = useApp();
  const lock = useFlightLock();
  const cooldown = useCooldown('set-password');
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
      (e) => { if (live) setLoadError(errText(e, t('auth.couldntLoadAccount'))); },
    );
    return () => { live = false; };
  }, [attempt]);

  const useCurrent = !!m?.hasPassword && !forgot;
  const title = m?.hasPassword ? t('auth.changePassword') : t('auth.setPassword');

  const run = (fn: () => Promise<void>, fallback: string) => lock.run(async () => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(errText(e, fallback)); } finally { setBusy(false); }
  });

  const save = async (proof: { currentPassword: string } | { code: string }) => {
    await auth.setPassword(next, proof);
    toast(m?.hasPassword ? t('auth.passwordChanged') : t('auth.passwordSetToast'));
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
    void run(() => (useCurrent ? save({ currentPassword: current }) : requestCode()), useCurrent ? t('auth.couldntSavePassword') : t('auth.couldntSendCodeShort'));
  };
  const verify = () => {
    if (!isOtpCode(code)) return setError(t('auth.enterCodeFromEmail'));
    void run(() => save({ code }), t('auth.couldntSavePassword'));
  };

  if (!m) {
    return (
      <Screen>
        <Header title={t('auth.password')} />
        <View style={{ padding: 24, gap: 12 }}>
          <AppText color={colors.textSecondary}>{!isApiConfigured ? 'Passwords need the PingUp server (demo mode).' : loadError ?? t('common.loading')}</AppText>
          {loadError ? <Button title={t('common.tryAgain')} variant="secondary" onPress={() => { setLoadError(null); setAttempt((n) => n + 1); }} /> : null}
        </View>
      </Screen>
    );
  }

  const check = validatePassword(next);
  const type = (set: (v: string) => void) => (v: string) => { set(v); setError(null); };
  const intro = { fontSize: 15, lineHeight: 22 } as const;

  return (
    <Screen>
      <Header title={step === 'code' ? t('auth.enterCode') : title} back={step === 'code' ? () => { setStep('password'); setError(null); } : undefined} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 20, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
          {step === 'code' ? (
            <>
              <AppText style={intro} color={colors.textSecondary}>
                {fillParts(t('auth.codeEmailedTo'), { email: <AppText style={{ fontFamily: fonts.semibold }}>{m.email}</AppText> })}
              </AppText>
              <View style={{ marginTop: 24 }}>
                <Field
                  key="code" label={t('auth.codeLabel')} icon={KeyRound} value={code} onChangeText={type((v) => setCode(v.replace(/\D/g, '').slice(0, 6)))} autoFocus
                  placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6} style={{ letterSpacing: 6, fontSize: 18 }}
                  onSubmitEditing={verify}
                />
              </View>
              <FormError text={error} />
              <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={() => void run(requestCode, t('auth.couldntSendCodeShort'))} />
            </>
          ) : (
            <View style={{ gap: 16 }}>
              <AppText style={intro} color={colors.textSecondary}>
                {useCurrent
                  ? t('auth.setPasswordIntroCurrent')
                  : t('auth.setPasswordIntroNew', { email: m.email })}
              </AppText>
              {useCurrent ? (
                <View>
                  <Field label={t('auth.currentPassword')} icon={Lock} value={current} onChangeText={type(setCurrent)} password autoComplete="current-password" autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max} />
                  <Button title={t('auth.forgotUseEmailCode')} variant="text" onPress={() => { setForgot(true); setError(null); }} />
                </View>
              ) : null}
              <Field
                label={t('auth.newPassword')} icon={Lock} value={next} onChangeText={type(setNext)} password autoComplete="new-password" textContentType="newPassword"
                autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max}
                hint={(
                  <AppText variant="caption" color={next && !check.ok ? colors.danger : colors.textSecondary} style={{ marginTop: 6 }}>
                    {!next ? t('auth.newPasswordHint', { count: LIMITS.password.min }) : check.ok ? t('auth.looksGood') : check.reason}
                  </AppText>
                )}
              />
              <Field label={t('auth.confirmNewPassword')} icon={Lock} value={again} onChangeText={type(setAgain)} password autoComplete="new-password" textContentType="newPassword"
                autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max} returnKeyType="done" onSubmitEditing={submit} />
              <FormError text={error} />
            </View>
          )}
          <View style={{ flex: 1, minHeight: 24 }} />
          <Button
            title={busy ? (step === 'password' && !useCurrent ? t('auth.sendingCode') : t('auth.saving')) : title}
            onPress={step === 'code' ? verify : submit}
            disabled={busy}
          />
          <BottomInset extra={12} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
