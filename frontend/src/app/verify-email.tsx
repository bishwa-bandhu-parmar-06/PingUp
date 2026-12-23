import React, { useEffect, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { KeyRound, MailCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { DemoNote, FormError, ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useFlightLock } from '@/lib/flightLock';
import { reloadMyAccount } from '@/lib/myAccount';
import { nav } from '@/lib/nav';
import { useCooldown } from '@/lib/useCooldown';
import { isOtpCode } from '@/lib/validation';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** Confirm the email address with the 6-digit code we emailed. Shown right after signup (?next=profile-setup) and
 *  from Settings › Account › Sign-in methods (back when done). */
export default function VerifyEmail() {
  const params = useLocalSearchParams<{ next?: string; email?: string }>();
  const afterSignup = params.next === 'profile-setup';
  const { toast } = useApp();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useFlightLock();
  // signup has just sent one: wait out the resend cooldown before offering another
  const cooldown = useCooldown();
  useEffect(() => {
    if (afterSignup) cooldown.start(60);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // right after signup the screen underneath is Sign up / Log in: Android back must not return a
  // signed-in user there — it skips to profile setup instead (same as "Do it later")
  useEffect(() => {
    if (!afterSignup) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      router.replace('/profile-setup');
      return true;
    });
    return () => sub.remove();
  }, [afterSignup]);

  const done = () => (afterSignup ? router.replace('/profile-setup') : nav.back());

  const resend = () => lock.run(async () => {
    if (busy || cooldown.left > 0) return;
    setError(null);
    if (!isApiConfigured) { cooldown.start(30); return; }
    setBusy(true);
    try {
      const r = await auth.requestEmailVerification();
      if (r.alreadyVerified) { void reloadMyAccount(); toast('Your email is already verified'); done(); return; }
      cooldown.start(r.resendAfterSeconds);
      // sent:false — skipped inside the server's resend cooldown; the code we sent last still works
      toast(r.sent === false ? 'We sent a code a moment ago — check your email (and spam)' : 'We sent a new code');
    } catch (e) {
      if (e instanceof ApiError && e.isNetwork) toast(e.message);
      else setError(e instanceof ApiError ? e.message : 'Couldn’t send a code — try again.');
    } finally {
      setBusy(false);
    }
  });

  const verify = () => lock.run(async () => {
    if (!isOtpCode(code) || busy) return;
    setError(null);
    if (!isApiConfigured) { done(); return; }
    setBusy(true);
    try {
      await auth.verifyEmail(code);
      // Account / Profile show "not verified" from this cache until it reloads
      void reloadMyAccount();
      toast('Email verified ✓');
      done();
    } catch (e) {
      setCode('');
      if (e instanceof ApiError && e.isNetwork) toast(e.message);
      else if (e instanceof ApiError && e.status === 429) setError('Too many wrong codes — wait a few minutes, then request a new one.');
      else if (e instanceof ApiError && e.code === 'invalid_code') {
        const left = Number(e.details?.attemptsLeft);
        setError(Number.isFinite(left) && left > 0 ? `Wrong code — ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'That code didn’t work. Request a new one.');
      } else setError(e instanceof ApiError ? e.message : 'Couldn’t verify — try again.');
    } finally {
      setBusy(false);
    }
  });

  return (
    <Screen>
      <Header flat back={afterSignup ? false : true} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingBottom: 16, paddingTop: afterSignup ? 28 : 0 }} keyboardShouldPersistTaps="handled">
          <View style={{ width: 56, height: 56, borderRadius: 18, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border }}>
            <MailCheck size={26} color={colors.accentText} />
          </View>
          <AppText variant="h1" style={{ marginTop: 20 }}>Verify your email</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8, lineHeight: 21 }}>
            Enter the 6-digit code we emailed{typeof params.email === 'string' && params.email ? ` to ${params.email}` : ''}. It keeps your account safe and lets you log in with an email code.
          </AppText>
          <View style={{ marginTop: 28 }}>
            <Field
              label="6-digit code" icon={KeyRound} value={code} onChangeText={(t) => { setCode(t.replace(/\D/g, '').slice(0, 6)); setError(null); }}
              placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6}
              returnKeyType="go" onSubmitEditing={verify} autoFocus style={{ letterSpacing: 6, fontSize: 18 }}
            />
          </View>
          <FormError text={error} />
          <Button title={busy ? 'Verifying…' : 'Verify email'} disabled={!isOtpCode(code) || busy} onPress={verify} style={{ marginTop: 24 }} />
          <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={resend} />
          {!isApiConfigured ? <DemoNote text="Demo build: any 6-digit code works." /> : null}
          <View style={{ flex: 1, minHeight: 24 }} />
          {afterSignup ? (
            <Pressable onPress={done} hitSlop={8} accessibilityRole="button" style={{ alignSelf: 'center', paddingVertical: 16 }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.textSecondary}>Do it later (Settings › Account)</AppText>
            </Pressable>
          ) : null}
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
