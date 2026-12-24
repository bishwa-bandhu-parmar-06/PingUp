import React, { useCallback, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { KeyRound, Mail, PowerOff, ShieldAlert, ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError, ResendRow } from '@/components/AuthBits';
import { Button, Card, Field, Row, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { LoadError } from '@/components/LoadError';
import { ReauthFields, emptyReauth, reauthError, reauthProof, type ReauthValue } from '@/components/ReauthFields';
import { BottomInset, Screen } from '@/components/Screen';
import { TwoStepPinField } from '@/components/TwoStepPinField';
import { t } from '@/i18n';
import { useFlightLock } from '@/lib/flightLock';
import { clearReminder, restartReminder } from '@/lib/twoStep';
import { newPinProblem, waitLeft } from '@/lib/twoStepCore';
import { useCooldown } from '@/lib/useCooldown';
import { isOtpCode, validateEmail } from '@/lib/validation';
import { ApiError, api, auth, errorText, isApiConfigured } from '@/services/api';
import type { TwoStepStatus } from '@/services/api/auth';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

type Panel = null | 'change' | 'email' | 'off';

const pinError = (e: unknown) => {
  if (!(e instanceof ApiError)) return t('accountExtras.somethingWrong');
  if (e.code === 'invalid_pin') {
    const left = Number(e.details?.attemptsLeft);
    return Number.isFinite(left) ? t('accountExtras.wrongPinLeft', { count: left }) : t('accountExtras.wrongPin');
  }
  if (e.code === 'invalid_code') return t('auth.codeWrongOrExpired');
  return errorText(e);
};

/** Settings › Account › Two-step verification: a 6-digit PIN asked whenever the account signs in on a phone. */
export default function TwoStep() {
  const { toast } = useApp();
  const lock = useFlightLock();
  const cooldown = useCooldown('two-step');
  const [st, setSt] = useState<TwoStepStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [now] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [current, setCurrent] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  // turning on, or adding / changing the recovery email: the password or an emailed code too
  const [proof, setProof] = useState<ReauthValue>(emptyReauth);

  const refresh = useCallback(async () => {
    if (!isApiConfigured) return;
    setSt(await auth.twoStepStatus());
  }, []);
  const reload = useCallback(() => {
    setLoadFailed(false);
    void refresh().catch(() => setLoadFailed(true));
  }, [refresh]);
  useFocusEffect(reload);

  const clearForm = () => { setPin(''); setPin2(''); setCurrent(''); setEmail(''); setCode(''); setProof((p) => ({ ...emptyReauth, mode: p.mode })); setError(null); };
  const run = (fn: () => Promise<void>) => lock.run(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(reauthError(e, proof) ?? pinError(e)); setCurrent(''); } finally { setBusy(false); }
  });
  const me = async () => (await api.currentUserId()) ?? '';

  const emailOk = !email.trim() || validateEmail(email).ok;
  const turnOn = () => run(async () => {
    const problem = newPinProblem(pin, pin2) ?? (emailOk ? null : t('accountExtras.invalidRecoveryEmail'));
    if (problem) { setError(problem); return; }
    const p = reauthProof(proof);
    if (!p) { setError(proof.mode === 'password' ? t('security.enterPassword') : t('security.enterCode')); return; }
    const r = await auth.enableTwoStep(pin, email.trim() || undefined, p);
    setSt(r);
    clearForm();
    void restartReminder(await me());
    if (r.codeSent) cooldown.start(60);
    toast(t('accountExtras.twoStepIsOn'));
  });
  const changePin = () => run(async () => {
    const problem = current.length !== 6 ? t('accountExtras.enterCurrentPin') : newPinProblem(pin, pin2);
    if (problem) { setError(problem); return; }
    setSt(await auth.changeTwoStepPin(current, pin));
    clearForm();
    setPanel(null);
    void restartReminder(await me());
    toast(t('auth.pinChanged'));
  });
  const saveEmail = (remove: boolean) => run(async () => {
    if (current.length !== 6) { setError(t('accountExtras.enterPin')); return; }
    if (!remove && !validateEmail(email).ok) { setError(t('auth.enterValidEmail')); return; }
    const p = remove ? {} : reauthProof(proof);
    if (!p) { setError(proof.mode === 'password' ? t('security.enterPassword') : t('security.enterCode')); return; }
    const r = await auth.setRecoveryEmail(current, remove ? null : email.trim(), p);
    setSt(r);
    clearForm();
    setPanel(null);
    if (r.codeSent) cooldown.start(60);
    toast(remove ? t('accountExtras.recoveryEmailRemoved') : t('accountExtras.recoveryCodeSent'));
  });
  const verifyEmail = () => run(async () => {
    if (!isOtpCode(code)) return;
    setSt(await auth.verifyRecoveryEmail(code));
    setCode('');
    toast(t('accountExtras.recoveryEmailConfirmed'));
  });
  const resend = () => run(async () => {
    const r = await auth.resendRecoveryCode();
    if (r.sent) { cooldown.start(60); toast(t('accountExtras.codeSent')); }
  });
  const turnOff = () => run(async () => {
    if (current.length !== 6) { setError(t('accountExtras.enterPin')); return; }
    setSt(await auth.disableTwoStep(current));
    clearForm();
    setPanel(null);
    void clearReminder(await me());
    toast(t('accountExtras.twoStepIsOff'));
  });
  const cancelReset = () => run(async () => {
    setSt(await auth.cancelPinReset());
    toast(t('accountExtras.pinResetCancelled'));
  });

  const open = (p: Panel) => { clearForm(); setPanel(panel === p ? null : p); };

  if (!isApiConfigured) {
    return (
      <Screen>
        <Header title={t('accountExtras.twoStepTitle')} />
        <AppText color={colors.textSecondary} style={{ padding: 24 }}>{t('accountExtras.needsServer')}</AppText>
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title={t('accountExtras.twoStepTitle')} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 16, marginTop: 8, padding: 16, borderRadius: 16, backgroundColor: colors.accentTint }}>
            <ShieldCheck size={20} color={colors.accentText} />
            <AppText variant="caption" style={{ flex: 1, lineHeight: 19 }}>
              {t('accountExtras.twoStepIntro')}
            </AppText>
          </View>

          {!st && loadFailed ? <LoadError compact title={t('accountExtras.couldntLoadTwoStep')} onRetry={reload} /> : !st ? <ActivityIndicator style={{ marginTop: 24 }} color={colors.accentText} /> : !st.enabled ? (
            <>
              <SectionLabel>{t('accountExtras.turnOn')}</SectionLabel>
              <Card style={{ padding: 16, gap: 12 }}>
                <TwoStepPinField label={t('accountExtras.createPin')} value={pin} onChange={(v) => { setPin(v); setError(null); }} editable={!busy} />
                <TwoStepPinField label={t('accountExtras.confirmPin')} value={pin2} onChange={(v) => { setPin2(v); setError(null); }} editable={!busy} />
                <Field
                  label={t('accountExtras.recoveryEmailOptional')} icon={Mail} value={email} onChangeText={(v) => { setEmail(v); setError(null); }}
                  placeholder="you@email.com" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" editable={!busy}
                />
                <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>
                  {t('accountExtras.recoveryHint')}
                </AppText>
                <ReauthFields value={proof} onChange={(v) => { setProof(v); setError(null); }} editable={!busy} />
                <FormError text={error} />
                <Button title={busy ? t('accountExtras.turningOn') : t('accountExtras.turnOn')} disabled={busy || pin.length !== 6 || pin2.length !== 6} onPress={turnOn} />
              </Card>
            </>
          ) : (
            <>
              {st.resetAvailableAt ? (
                <Card style={{ marginTop: 16, padding: 16, gap: 10 }}>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <ShieldAlert size={20} color={colors.danger} />
                    <AppText style={{ flex: 1, lineHeight: 20 }}>
                      {t('accountExtras.resetRequested', { when: waitLeft(st.resetAvailableAt, now) })}
                    </AppText>
                  </View>
                  <Button title={t('accountExtras.cancelReset')} variant="secondary" disabled={busy} onPress={cancelReset} />
                </Card>
              ) : null}
              <SectionLabel>{t('common.on')}</SectionLabel>
              <Card>
                <Row icon={KeyRound} title={t('auth.changePin')} onPress={() => open('change')} />
                <Row
                  icon={Mail}
                  title={st.recoveryEmail ? t('accountExtras.changeRecoveryEmail') : t('accountExtras.addRecoveryEmail')}
                  subtitle={st.recoveryEmail
                    ? (st.recoveryEmailVerified ? st.recoveryEmail : t('accountExtras.emailNotConfirmed', { email: st.recoveryEmail }))
                    : t('accountExtras.recoveryEmailSub')}
                  onPress={() => open('email')}
                />
                <Row icon={PowerOff} title={t('accountExtras.turnOff')} danger onPress={() => open('off')} />
              </Card>

              {st.recoveryEmail && !st.recoveryEmailVerified && !panel ? (
                <Card style={{ marginTop: 16, padding: 16, gap: 12 }}>
                  <AppText style={{ lineHeight: 20 }}>{t('accountExtras.enterEmailedCode', { email: st.recoveryEmail })}</AppText>
                  <Field
                    label={t('auth.codeLabel')} icon={KeyRound} value={code} onChangeText={(v) => { setCode(v.replace(/\D/g, '').slice(0, 6)); setError(null); }}
                    placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6} onSubmitEditing={verifyEmail}
                  />
                  <FormError text={error} />
                  <Button title={t('accountExtras.confirmEmail')} disabled={busy || !isOtpCode(code)} onPress={verifyEmail} />
                  <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={resend} />
                </Card>
              ) : null}

              {panel ? (
                <Card style={{ marginTop: 16, padding: 16, gap: 12 }}>
                  <TwoStepPinField label={panel === 'change' ? t('accountExtras.currentPin') : t('accountExtras.yourPin')} value={current} onChange={(v) => { setCurrent(v); setError(null); }} editable={!busy} autoFocus />
                  {panel === 'change' ? (
                    <>
                      <TwoStepPinField label={t('accountExtras.newPin')} value={pin} onChange={(v) => { setPin(v); setError(null); }} editable={!busy} />
                      <TwoStepPinField label={t('accountExtras.confirmNewPin')} value={pin2} onChange={(v) => { setPin2(v); setError(null); }} editable={!busy} />
                    </>
                  ) : panel === 'email' ? (
                    <>
                      <Field
                        label={t('accountExtras.recoveryEmail')} icon={Mail} value={email} onChangeText={(v) => { setEmail(v); setError(null); }}
                        placeholder="you@email.com" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" editable={!busy}
                      />
                      {email.trim() ? <ReauthFields value={proof} onChange={(v) => { setProof(v); setError(null); }} editable={!busy} /> : null}
                    </>
                  ) : (
                    <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>{t('accountExtras.turnOffNote')}</AppText>
                  )}
                  <FormError text={error} />
                  {panel === 'change' ? <Button title={t('accountExtras.savePin')} disabled={busy} onPress={changePin} /> : null}
                  {panel === 'email' ? <Button title={t('accountExtras.saveEmail')} disabled={busy || !email.trim()} onPress={() => saveEmail(false)} /> : null}
                  {panel === 'email' && st.recoveryEmail ? <Button title={t('accountExtras.removeRecoveryEmail')} variant="danger" disabled={busy} onPress={() => saveEmail(true)} /> : null}
                  {panel === 'off' ? <Button title={t('accountExtras.turnOff')} variant="danger" disabled={busy} onPress={turnOff} /> : null}
                  <Button title={t('common.cancel')} variant="text" onPress={() => open(null)} />
                </Card>
              ) : null}
            </>
          )}
          <BottomInset extra={24} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
