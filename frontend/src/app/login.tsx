import React, { useRef, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { AtSign, Info, KeyRound, Lock, Mail } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { DemoNote, FormError, ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { GoogleSignInButton } from '@/components/GoogleSignIn';
import { PasskeySignInButton } from '@/components/PasskeySignIn';
import { Logo } from '@/components/Logo';
import { BottomInset, Screen } from '@/components/Screen';
import { PASSWORD_REMOVED_MESSAGE } from '@/components/screenLogic';
import { loginLockedMessage, loginMismatchMessage, normalizeIdentifier, sessionEndedNotice } from '@/lib/authMessages';
import { useFlightLock } from '@/lib/flightLock';
import { t } from '@/i18n';
import { normalizeE164, prettyE164 } from '@/lib/phone';
import { pendingCodeFor, useCooldown } from '@/lib/useCooldown';
import { identifierKind, isOtpCode, LIMITS, validateEmail } from '@/lib/validation';
import { nav } from '@/lib/nav';
import { openTwoStepIfRequired } from '@/lib/twoStep';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import { connectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

type Tab = 'password' | 'otp';

function Tabs({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  const item = (t: Tab, label: string) => {
    const active = tab === t;
    return (
      <Pressable
        key={t}
        onPress={() => onChange(t)}
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        style={{ flex: 1, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: active ? colors.raised : 'transparent' }}
      >
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={active ? colors.text : colors.textSecondary}>{label}</AppText>
      </Pressable>
    );
  };
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
      {item('password', t('auth.password'))}
      {item('otp', t('auth.emailOtp'))}
    </View>
  );
}

/** Shown when the last session ended on its own (e.g. this phone was replaced by a sign-in elsewhere). */
function Notice({ text }: { text: string }) {
  return (
    <View accessibilityRole="alert" style={{ flexDirection: 'row', gap: 10, marginTop: 24, padding: 14, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderStrong }}>
      <Info size={18} color={colors.accentText} />
      <AppText variant="caption" style={{ flex: 1, lineHeight: 18 }}>{text}</AppText>
    </View>
  );
}

/** 02 · Log in — two tabs + Google. */
export default function Login() {
  const params = useLocalSearchParams<{ ended?: string; identifier?: string }>();
  const notice = sessionEndedNotice(typeof params.ended === 'string' ? params.ended : null);
  const { toast, setProfile } = useApp();
  // reopened while a code's countdown still runs: back on its code step
  const [pending] = useState(() => (typeof params.identifier === 'string' ? null : pendingCodeFor('login')));
  const [tab, setTab] = useState<Tab>(pending ? 'otp' : 'password');
  // no pre-filled credentials — nothing sensitive ships in the bundle
  const [identifier, setIdentifier] = useState(typeof params.identifier === 'string' ? params.identifier : '');
  const [pw, setPw] = useState('');
  const pwRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [otpEmail, setOtpEmail] = useState(pending ?? '');
  const [otpStep, setOtpStep] = useState<'email' | 'code'>(pending ? 'code' : 'email');
  const [code, setCode] = useState('');
  const [sentNote, setSentNote] = useState('');
  const [busy, setBusy] = useState(false);
  /** blocks a second tap before React re-renders (see lib/flightLock) */
  const lock = useFlightLock();
  const cooldown = useCooldown('login', otpEmail);
  const [error, setError] = useState<string | null>(null);

  const kind = identifierKind(identifier);
  const e164 = kind === 'mobile' ? normalizeE164(identifier) : undefined;
  const pwValid = !!kind && pw.length >= 1 && pw.length <= LIMITS.password.max;
  const emailOk = validateEmail(otpEmail).ok;

  const signedIn = (r: { user: { name: string; about: string }; passwordRemoved?: boolean }) => {
    setProfile(r.user.name, r.user.about);
    connectSocket();
    if (r.passwordRemoved) toast(PASSWORD_REMOVED_MESSAGE);
    nav.replace('/chats');
  };

  const switchTab = (t: Tab) => {
    setTab(t);
    setError(null);
    // carry an email typed on the Password tab over to the OTP tab
    if (t === 'otp' && !otpEmail && identifierKind(identifier) === 'email') setOtpEmail(identifier.trim());
  };

  /* ---------------- Password tab ---------------- */
  const submitPassword = () => lock.run(async () => {
    if (!pwValid || busy) return;
    setError(null);
    if (!isApiConfigured) {
      nav.replace('/chats');
      return;
    }
    setBusy(true);
    try {
      const r = await auth.login(normalizeIdentifier(identifier, normalizeE164), pw);
      setPw('');
      signedIn(r);
    } catch (e) {
      if (openTwoStepIfRequired(e)) setPw('');
      else if (e instanceof ApiError && e.isNetwork) toast(e.message);
      else if (e instanceof ApiError && e.status === 429) setError(loginLockedMessage(e));
      else if (e instanceof ApiError && e.status === 401) setError(loginMismatchMessage());
      else setError(e instanceof ApiError ? e.message : t('auth.couldntLogIn'));
    } finally {
      setBusy(false);
    }
  });

  /* ---------------- Email OTP tab ---------------- */
  const sendOtp = () => lock.run(async () => {
    if (!emailOk || busy || cooldown.left > 0) return;
    setError(null);
    if (!isApiConfigured) {
      setSentNote('Demo build: no email is sent — any 6-digit code works.');
      setOtpStep('code');
      cooldown.start(30);
      return;
    }
    setBusy(true);
    try {
      const r = await auth.requestLoginCode(otpEmail.trim());
      setSentNote(t('auth.codeSentNote', { message: r.message, count: r.expiresInMinutes }));
      setOtpStep('code');
      cooldown.start(r.resendAfterSeconds);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setError(t('auth.waitBeforeAnotherCode'));
        cooldown.start(Number(e.details?.retryAfterSeconds ?? 60));
      } else if (e instanceof ApiError && e.isNetwork) toast(e.message);
      else setError(e instanceof ApiError ? e.message : t('auth.couldntSendCode'));
    } finally {
      setBusy(false);
    }
  });

  const verifyOtp = () => lock.run(async () => {
    if (!isOtpCode(code) || busy) return;
    setError(null);
    if (!isApiConfigured) {
      nav.replace('/chats');
      return;
    }
    setBusy(true);
    try {
      signedIn(await auth.verifyLoginCode(otpEmail.trim(), code));
    } catch (e) {
      setCode('');
      if (openTwoStepIfRequired(e)) return;
      if (e instanceof ApiError && e.isNetwork) toast(e.message);
      else if (e instanceof ApiError && e.status === 429) setError(loginLockedMessage(e));
      else if (e instanceof ApiError && e.code === 'invalid_code') {
        const left = Number(e.details?.attemptsLeft);
        setError(Number.isFinite(left) && left > 0 ? t('auth.wrongCodeTriesLeft', { count: left }) : t('auth.codeDidntWork'));
      } else setError(e instanceof ApiError ? e.message : t('auth.couldntVerify'));
    } finally {
      setBusy(false);
    }
  });

  return (
    <Screen>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingTop: 28 }} keyboardShouldPersistTaps="handled">
          <Logo size={54} />
          <AppText variant="h1" style={{ marginTop: 32 }}>{t('auth.welcomeBack')}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8 }}>{t('auth.loginSubtitle')}</AppText>
          {notice ? <Notice text={notice} /> : null}

          <View style={{ marginTop: 28 }}>
            <Tabs tab={tab} onChange={switchTab} />
          </View>

          {tab === 'password' ? (
            <>
              <View style={{ marginTop: 20, gap: 16 }}>
                <Field
                  label={t('auth.identifierLabel')} icon={AtSign} value={identifier} onChangeText={(v) => { setIdentifier(v); setError(null); }}
                  placeholder="you@email.com · aditya.v · 98765 43210" autoCapitalize="none" autoCorrect={false} autoComplete="username" textContentType="username"
                  maxLength={LIMITS.email.max} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => pwRef.current?.focus()}
                  hint={e164 ? <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 6 }}>{t('auth.mobileHint', { number: prettyE164(e164) })}</AppText> : undefined}
                />
                <Field
                  inputRef={pwRef} label={t('auth.password')} icon={Lock} value={pw} onChangeText={(v) => { setPw(v); setError(null); }} placeholder={t('auth.yourPassword')} password
                  autoComplete="current-password" textContentType="password" autoCorrect={false} autoCapitalize="none" maxLength={LIMITS.password.max}
                  returnKeyType="go" onSubmitEditing={submitPassword}
                />
              </View>
              <FormError text={error} />
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 14 }}>
                <Pressable
                  onPress={() => router.push({ pathname: '/forgot-password', params: identifier.trim() ? { identifier: identifier.trim() } : {} })}
                  hitSlop={8}
                  accessibilityRole="link"
                >
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.accentText}>{t('auth.forgotPassword')}</AppText>
                </Pressable>
              </View>
              <Button title={busy ? t('auth.loggingIn') : t('auth.logIn')} disabled={!pwValid || busy} onPress={submitPassword} style={{ marginTop: 22 }} />
            </>
          ) : otpStep === 'email' ? (
            <>
              <View style={{ marginTop: 20 }}>
                <Field
                  label={t('auth.email')} icon={Mail} value={otpEmail} onChangeText={(v) => { setOtpEmail(v); setError(null); }}
                  placeholder="you@email.com" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress"
                  maxLength={LIMITS.email.max} returnKeyType="send" onSubmitEditing={sendOtp}
                />
              </View>
              <FormError text={error} />
              <Button title={busy ? t('auth.sending') : t('auth.sendOtp')} disabled={!emailOk || busy || cooldown.left > 0} onPress={sendOtp} style={{ marginTop: 22 }} />
              {cooldown.left > 0 ? <DemoNote text={t('auth.requestAnotherIn', { seconds: cooldown.left })} /> : null}
            </>
          ) : (
            <>
              <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 18, lineHeight: 18 }}>{sentNote}</AppText>
              <View style={{ marginTop: 14 }}>
                <Field
                  label={t('auth.codeLabel')} icon={KeyRound} value={code} onChangeText={(v) => { setCode(v.replace(/\D/g, '').slice(0, 6)); setError(null); }}
                  placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6}
                  returnKeyType="go" onSubmitEditing={verifyOtp} autoFocus style={{ letterSpacing: 6, fontSize: 18 }}
                />
              </View>
              <FormError text={error} />
              <Button title={busy ? t('auth.verifying') : t('auth.logIn')} disabled={!isOtpCode(code) || busy} onPress={verifyOtp} style={{ marginTop: 22 }} />
              <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={sendOtp} />
              <Pressable onPress={() => { setOtpStep('email'); setCode(''); setError(null); }} hitSlop={8} accessibilityRole="button" style={{ alignSelf: 'center', paddingVertical: 8 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.textSecondary}>{t('auth.useDifferentEmail')}</AppText>
              </Pressable>
            </>
          )}

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 22 }}>
            <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
            <AppText variant="caption" color={colors.textSecondary}>{t('auth.or').toUpperCase()}</AppText>
            <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
          </View>
          <GoogleSignInButton />
          {isApiConfigured ? <PasskeySignInButton /> : null}
          {!isApiConfigured ? <DemoNote text="Demo build (no EXPO_PUBLIC_API_URL): any valid username + password signs you in." /> : null}

          <View style={{ flex: 1, minHeight: 32 }} />
          <View style={{ flexDirection: 'row', justifyContent: 'center', paddingVertical: 16 }}>
            <AppText color={colors.textSecondary} style={{ fontSize: 14 }}>{t('auth.newToPingUp')}</AppText>
            <Pressable onPress={() => router.push('/signup')} hitSlop={8} accessibilityRole="link">
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14, textDecorationLine: 'underline', textDecorationColor: colors.accentText }}>{t('auth.createAccount')}</AppText>
            </Pressable>
          </View>
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
