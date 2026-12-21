import React, { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AtSign, KeyRound } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { DemoNote, FormError, ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useFlightLock } from '@/lib/flightLock';
import { nav } from '@/lib/nav';
import { useCooldown } from '@/lib/useCooldown';
import { identifierKind, isOtpCode, LIMITS } from '@/lib/validation';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import { connectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/** Login with a 6-digit code sent to the account's **email** (username, email or mobile identifies it). */
export default function OtpLogin() {
  const params = useLocalSearchParams<{ identifier?: string }>();
  const { toast, setProfile } = useApp();
  const [identifier, setIdentifier] = useState(typeof params.identifier === 'string' ? params.identifier : '');
  const [step, setStep] = useState<'identify' | 'code'>('identify');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  /** blocks a second tap before React re-renders (see lib/flightLock) */
  const lock = useFlightLock();
  const [error, setError] = useState<string | null>(null);
  const [sentNote, setSentNote] = useState('');
  const cooldown = useCooldown();

  const send = () => lock.run(async () => {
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
      const r = await auth.requestLoginCode(identifier.trim());
      setSentNote(`${r.message} It expires in ${r.expiresInMinutes} minutes.`);
      setStep('code');
      cooldown.start(r.resendAfterSeconds);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setError('Please wait a moment before requesting another code.');
        cooldown.start(Number(e.details?.retryAfterSeconds ?? 60));
      } else if (e instanceof ApiError && e.isNetwork) toast(e.message);
      else setError(e instanceof ApiError ? e.message : 'Couldn’t send the code — try again.');
    } finally {
      setBusy(false);
    }
  });

  const verify = () => lock.run(async () => {
    if (!isOtpCode(code) || busy) return;
    setError(null);
    if (!isApiConfigured) {
      nav.replace('/chats');
      return;
    }
    setBusy(true);
    try {
      const r = await auth.verifyLoginCode(identifier.trim(), code);
      setProfile(r.user.name, r.user.about);
      connectSocket();
      nav.replace('/chats');
    } catch (e) {
      setCode('');
      if (e instanceof ApiError && e.isNetwork) toast(e.message);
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
      <Header flat back={step === 'code' ? () => { setStep('identify'); setCode(''); setError(null); } : true} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 16 }} keyboardShouldPersistTaps="handled">
          <AppText variant="h1">{step === 'identify' ? 'Log in with a code' : 'Check your email'}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8 }}>
            {step === 'identify'
              ? 'Enter your username, email or mobile number. We’ll email a 6-digit code to the address on your account.'
              : sentNote}
          </AppText>

          {step === 'identify' ? (
            <View style={{ marginTop: 28 }}>
              <Field
                label="Username, email or mobile" icon={AtSign} value={identifier} onChangeText={(t) => { setIdentifier(t); setError(null); }}
                placeholder="aditya.v · you@email.com · +91 98765 43210" autoCapitalize="none" autoCorrect={false} autoComplete="username"
                maxLength={LIMITS.email.max} returnKeyType="send" onSubmitEditing={send} autoFocus
              />
              <FormError text={error} />
              <Button title={busy ? 'Sending…' : 'Email me a code'} disabled={!identifierKind(identifier) || busy || cooldown.left > 0} onPress={send} style={{ marginTop: 24 }} />
              {cooldown.left > 0 ? <DemoNote text={`You can request another code in ${cooldown.left}s.`} /> : null}
            </View>
          ) : (
            <View style={{ marginTop: 28 }}>
              <Field
                label="6-digit code" icon={KeyRound} value={code} onChangeText={(t) => { setCode(t.replace(/\D/g, '').slice(0, 6)); setError(null); }}
                placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6}
                returnKeyType="go" onSubmitEditing={verify} autoFocus style={{ letterSpacing: 6, fontSize: 18 }}
              />
              <FormError text={error} />
              <Button title={busy ? 'Verifying…' : 'Log in'} disabled={!isOtpCode(code) || busy} onPress={verify} style={{ marginTop: 24 }} />
              <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={send} />
            </View>
          )}
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
