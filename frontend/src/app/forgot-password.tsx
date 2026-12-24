import React, { useCallback, useEffect, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AtSign, KeyRound, Lock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { DemoNote, FormError, ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useFlightLock } from '@/lib/flightLock';
import { nav } from '@/lib/nav';
import { useCooldown } from '@/lib/useCooldown';
import { identifierKind, isOtpCode, LIMITS, passwordStrength, validatePassword } from '@/lib/validation';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import { connectSocket } from '@/services/socket';
import { openTwoStepIfRequired } from '@/lib/twoStep';
import { useApp } from '@/store/AppStore';
import { t, type TKey } from '@/i18n';
import { colors } from '@/theme';

const LABELS: TKey[] = ['auth.strengthTooShort', 'auth.strengthWeak', 'auth.strengthOkay', 'auth.strengthGood', 'auth.strengthStrong'];
type Step = 'identify' | 'code' | 'password';

/** Forgot password: identifier → 6-digit code by email → new password. Resetting signs out every other device and
 *  signs this one in. */
export default function ForgotPassword() {
  const params = useLocalSearchParams<{ identifier?: string }>();
  const { toast, setProfile } = useApp();
  const [step, setStep] = useState<Step>('identify');
  const [identifier, setIdentifier] = useState(typeof params.identifier === 'string' ? params.identifier : '');
  const [code, setCode] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  /** blocks a second tap before React re-renders (see lib/flightLock) */
  const lock = useFlightLock();
  const [error, setError] = useState<string | null>(null);
  const [sentNote, setSentNote] = useState('');
  const cooldown = useCooldown('forgot-password', identifier);
  const s = passwordStrength(pw);
  const pwCheck = validatePassword(pw);

  const fail = (e: unknown, fallback: string) => {
    if (e instanceof ApiError && e.isNetwork) toast(e.message);
    else if (e instanceof ApiError && e.status === 429) setError(t('auth.tooManyAttempts'));
    else setError(e instanceof ApiError ? e.message : fallback);
  };

  const requestCode = () => lock.run(async () => {
    if (!identifierKind(identifier) || busy) return;
    setError(null);
    if (!isApiConfigured) {
      setSentNote('Demo build: no email is sent — any 6-digit code works.');
      setStep('code');
      cooldown.start(30);
      return;
    }
    setBusy(true);
    try {
      const r = await auth.requestResetCode(identifier.trim());
      setSentNote(t('auth.codeSentNote', { message: r.message, count: r.expiresInMinutes }));
      setStep('code');
      cooldown.start(r.resendAfterSeconds);
    } catch (e) {
      fail(e, t('auth.couldntSendCode'));
    } finally {
      setBusy(false);
    }
  });

  const verifyCode = () => lock.run(async () => {
    if (!isOtpCode(code) || busy) return;
    setError(null);
    if (!isApiConfigured) {
      setStep('password');
      return;
    }
    setBusy(true);
    try {
      const r = await auth.verifyResetCode(identifier.trim(), code);
      setResetToken(r.resetToken);
      setStep('password');
    } catch (e) {
      setCode('');
      if (e instanceof ApiError && e.code === 'invalid_code') {
        const left = Number(e.details?.attemptsLeft);
        setError(Number.isFinite(left) && left > 0 ? t('auth.wrongCodeTriesLeft', { count: left }) : t('auth.codeDidntWork'));
      } else fail(e, t('auth.couldntVerify'));
    } finally {
      setBusy(false);
    }
  });

  const save = () => lock.run(async () => {
    if (!pwCheck.ok || pw !== pw2 || busy) return;
    setError(null);
    if (!isApiConfigured) {
      toast(t('auth.passwordUpdated'));
      nav.replace('/chats');
      return;
    }
    setBusy(true);
    try {
      const r = await auth.resetPassword(resetToken, pw);
      setPw('');
      setPw2('');
      setProfile(r.user.name, r.user.about);
      connectSocket();
      toast(t('auth.passwordUpdatedOthersOut'));
      nav.replace('/chats');
    } catch (e) {
      // two-step on: nothing changed yet; the PIN screen sends the new password with the PIN
      if (openTwoStepIfRequired(e, { newPassword: pw })) { setPw(''); setPw2(''); return; }
      if (e instanceof ApiError && e.status === 401) {
        setError(t('auth.resetLinkExpired'));
        setStep('identify');
      } else fail(e, t('auth.couldntUpdatePassword'));
    } finally {
      setBusy(false);
    }
  });

  // The code was consumed when it was verified (it became the reset token), so going back from
  // "Choose a new password" restarts at the identifier step instead of offering a dead code.
  const restart = useCallback(() => {
    setResetToken('');
    setCode('');
    setStep('identify');
    setError(null);
  }, []);
  const back = step === 'identify' ? true : restart;
  // Android back walks the steps the same way as ← (then leaves the screen)
  useEffect(() => {
    if (step === 'identify') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { restart(); return true; });
    return () => sub.remove();
  }, [step, restart]);

  return (
    <Screen>
      <Header flat back={back} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 16 }} keyboardShouldPersistTaps="handled">
          <AppText variant="h1">{step === 'identify' ? t('auth.resetTitle') : step === 'code' ? t('auth.checkEmailTitle') : t('auth.chooseNewPasswordTitle')}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8 }}>
            {step === 'identify'
              ? t('auth.resetIntro')
              : step === 'code'
                ? sentNote
                : t('auth.resetStayLoggedIn')}
          </AppText>

          {step === 'identify' ? (
            <View style={{ marginTop: 28 }}>
              <Field
                label={t('auth.identifierLabelReset')} icon={AtSign} value={identifier} onChangeText={(v) => { setIdentifier(v); setError(null); }}
                placeholder="aditya.v · you@email.com · +91 98765 43210" autoCapitalize="none" autoCorrect={false} autoComplete="username"
                maxLength={LIMITS.email.max} returnKeyType="send" onSubmitEditing={requestCode} autoFocus
              />
              <FormError text={error} />
              <Button title={busy ? t('auth.sending') : t('auth.emailMeCode')} disabled={!identifierKind(identifier) || busy || cooldown.left > 0} onPress={requestCode} style={{ marginTop: 24 }} />
              {cooldown.left > 0 ? <DemoNote text={t('auth.requestAnotherIn', { seconds: cooldown.left })} /> : null}
            </View>
          ) : step === 'code' ? (
            <View style={{ marginTop: 28 }}>
              <Field
                label={t('auth.codeLabel')} icon={KeyRound} value={code} onChangeText={(v) => { setCode(v.replace(/\D/g, '').slice(0, 6)); setError(null); }}
                placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6}
                returnKeyType="go" onSubmitEditing={verifyCode} autoFocus style={{ letterSpacing: 6, fontSize: 18 }}
              />
              <FormError text={error} />
              <Button title={busy ? t('auth.verifying') : t('common.continue')} disabled={!isOtpCode(code) || busy} onPress={verifyCode} style={{ marginTop: 24 }} />
              <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={requestCode} />
            </View>
          ) : (
            <View style={{ marginTop: 28, gap: 16 }}>
              <Field
                label={t('auth.newPassword')} icon={Lock} value={pw} onChangeText={(v) => { setPw(v); setError(null); }} password placeholder={t('auth.atLeastChars', { count: LIMITS.password.min })}
                autoComplete="new-password" textContentType="newPassword" autoCorrect={false} autoCapitalize="none" maxLength={LIMITS.password.max} autoFocus
                hint={
                  <View style={{ marginTop: 10 }}>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      {[0, 1, 2, 3].map((i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i < s ? colors.accentText : colors.border }} />)}
                    </View>
                    <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 6 }}>{pw.length > 0 && !pwCheck.ok ? pwCheck.reason : t('auth.strengthHint', { strength: t(LABELS[s]) })}</AppText>
                  </View>
                }
              />
              <Field
                label={t('auth.confirmNewPassword')} icon={Lock} value={pw2} onChangeText={(v) => { setPw2(v); setError(null); }} password placeholder={t('auth.typeItAgain')}
                autoComplete="new-password" textContentType="newPassword" autoCorrect={false} autoCapitalize="none" maxLength={LIMITS.password.max}
                returnKeyType="go" onSubmitEditing={save}
                hint={pw2.length > 0 && pw !== pw2 ? <FormError text={t('auth.passwordsDontMatch')} /> : null}
              />
              <FormError text={error} />
              <Button title={busy ? t('auth.saving') : t('auth.saveAndLogIn')} disabled={!pwCheck.ok || pw !== pw2 || busy} onPress={save} style={{ marginTop: 8 }} />
            </View>
          )}
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
