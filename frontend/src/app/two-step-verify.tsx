import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { KeyRound, ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError, ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { useAfterGoogleSignIn } from '@/components/GoogleSignIn';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { TwoStepPinField } from '@/components/TwoStepPinField';
import { shortDateTime, t } from '@/i18n';
import { useFlightLock } from '@/lib/flightLock';
import { nav } from '@/lib/nav';
import { useOnboardingBack } from '@/lib/onboardingBack';
import { clearPendingTwoStep, getPendingTwoStep, restartReminder } from '@/lib/twoStep';
import { waitLeft } from '@/lib/twoStepCore';
import { useCooldown } from '@/lib/useCooldown';
import { isOtpCode } from '@/lib/validation';
import { ApiError, auth, errorText } from '@/services/api';
import type { GoogleAuthPayload } from '@/services/api/auth';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const cancel = () => { clearPendingTwoStep(); nav.replace('/login'); };
const day = (iso: string) => shortDateTime(Date.parse(iso));

/** Sign-in step 2: the account has a two-step verification PIN. No session exists until it is right. */
export default function TwoStepVerify() {
  const pending = getPendingTwoStep();
  const { toast } = useApp();
  const after = useAfterGoogleSignIn();
  const lock = useFlightLock();
  const cooldown = useCooldown('two-step-verify');
  const [pin, setPin] = useState('');
  // render-time clock for the 7-day wait (fresh on each visit)
  const [now] = useState(() => Date.now());
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Forgot PIN: a code went to the recovery email, or the 7-day wait is running */
  const [forgot, setForgot] = useState<{ email?: string; waitUntil?: string } | null>(null);

  useEffect(() => { if (!pending) nav.replace('/login'); }, [pending]);
  useOnboardingBack(true, cancel);
  if (!pending) return null;
  const resetReady = (forgot?.waitUntil ?? pending.resetAvailableAt) && Date.parse((forgot?.waitUntil ?? pending.resetAvailableAt)!) <= now;

  const reset = pending.newPassword;
  const done = (r: GoogleAuthPayload) => {
    clearPendingTwoStep();
    void restartReminder(r.user.id);
    if (reset) toast(t('auth.passwordUpdatedOthersOut'));
    after(r);
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.isNetwork) toast(e.message);
    else if (e instanceof ApiError && e.code === 'two_step_expired') { toast(errorText(e)); cancel(); }
    else if (e instanceof ApiError && e.code === 'invalid_pin') {
      const left = Number(e.details?.attemptsLeft);
      setError(Number.isFinite(left) ? t('accountExtras.wrongPinLeft', { count: left }) : t('accountExtras.wrongPin'));
    } else if (e instanceof ApiError && e.code === 'invalid_code') setError(t('auth.codeWrongOrExpired'));
    else setError(errorText(e, t('accountExtras.somethingWrong')));
  };
  const run = (fn: () => Promise<void>) => lock.run(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); }
  });

  const submitPin = () => run(async () => {
    if (pin.length !== 6) return;
    try { done(await auth.verifyTwoStep(pending.challengeToken, pin, reset)); } finally { setPin(''); }
  });
  const askForgot = () => run(async () => {
    const r = await auth.forgotPin(pending.challengeToken);
    if (r.method === 'email') {
      setForgot({ email: r.email, waitUntil: r.resetAvailableAt ?? undefined });
      cooldown.start(60);
    } else if (r.method === 'wait') setForgot({ waitUntil: r.resetAvailableAt });
    else done(await auth.resetPin(pending.challengeToken, undefined, reset)); // turned off meanwhile: nothing left to check
  });
  // the recovery inbox may be lost (or not the owner's): the 7-day wait is always there
  const askWait = () => run(async () => {
    const r = await auth.forgotPin(pending.challengeToken, 'wait');
    if (r.method === 'wait') { setForgot({ waitUntil: r.resetAvailableAt }); setCode(''); }
    else if (r.method === 'none') done(await auth.resetPin(pending.challengeToken, undefined, reset));
  });
  const resetWithCode = () => run(async () => {
    if (!isOtpCode(code)) return;
    done(await auth.resetPin(pending.challengeToken, code, reset));
    if (!reset) toast(t('accountExtras.twoStepTurnedOff'));
  });
  const resetAfterWait = () => run(async () => {
    done(await auth.resetPin(pending.challengeToken, undefined, reset));
    if (!reset) toast(t('accountExtras.twoStepTurnedOff'));
  });

  return (
    <Screen>
      <Header title={t('accountExtras.twoStepTitle')} back={cancel} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16 }} keyboardShouldPersistTaps="handled">
          <View style={{ alignItems: 'center', marginBottom: 18 }}>
            <ShieldCheck size={44} color={colors.accentText} />
          </View>
          {!forgot?.email ? (
            <>
              <AppText style={{ lineHeight: 21, textAlign: 'center' }}>{t('accountExtras.enterTwoStepPin')}</AppText>
              {reset ? <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 19, textAlign: 'center', marginTop: 6 }}>{t('auth.resetNeedsPin')}</AppText> : null}
              <View style={{ marginTop: 20 }}>
                <TwoStepPinField value={pin} onChange={(p) => { setPin(p); setError(null); }} onSubmit={submitPin} autoFocus editable={!busy} />
              </View>
              <FormError text={error} />
              <Button title={busy ? t('auth.checking') : t('common.next')} disabled={pin.length !== 6 || busy} onPress={submitPin} style={{ marginTop: 20 }} />
              {!forgot ? <Button title={t('auth.forgotPin')} variant="text" disabled={busy} onPress={askForgot} style={{ marginTop: 8 }} /> : null}
            </>
          ) : (
            <>
              <AppText style={{ lineHeight: 21 }}>{t('accountExtras.codeToRecovery', { email: forgot.email })}</AppText>
              <View style={{ marginTop: 16 }}>
                <Field
                  label={t('auth.codeLabel')} icon={KeyRound} value={code} onChangeText={(v) => { setCode(v.replace(/\D/g, '').slice(0, 6)); setError(null); }}
                  placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6}
                  returnKeyType="go" onSubmitEditing={resetWithCode} autoFocus style={{ letterSpacing: 6, fontSize: 18 }}
                />
              </View>
              <FormError text={error} />
              <Button title={busy ? t('auth.checking') : t('accountExtras.resetPin')} disabled={!isOtpCode(code) || busy} onPress={resetWithCode} style={{ marginTop: 20 }} />
              <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={askForgot} />
              <Button title={t('security.waitInstead')} variant="text" disabled={busy} onPress={askWait} style={{ marginTop: 8 }} />
              <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18, textAlign: 'center' }}>{t('security.waitInsteadNote')}</AppText>
              <Button title={t('accountExtras.rememberPin')} variant="text" onPress={() => { setForgot(null); setCode(''); setError(null); }} />
            </>
          )}
          {forgot?.waitUntil && !forgot.email ? (
            <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 18, lineHeight: 19 }}>
              {resetReady
                ? t('accountExtras.waitOver')
                : t('accountExtras.waitRunning', { when: waitLeft(forgot.waitUntil, now), date: day(forgot.waitUntil) })}
            </AppText>
          ) : null}
          {resetReady && !forgot?.email ? <Button title={t('accountExtras.resetPinNow')} variant="secondary" disabled={busy} onPress={resetAfterWait} style={{ marginTop: 14 }} /> : null}
          <BottomInset extra={24} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
