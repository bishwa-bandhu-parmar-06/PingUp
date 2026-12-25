import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, View } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Google from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import Svg, { Path } from 'react-native-svg';
import { AppText } from '@/components/AppText';
import { PASSWORD_REMOVED_MESSAGE } from './screenLogic';
import { type FlightLock, useFlightLock } from '@/lib/flightLock';
import { pendingFromError, setPendingGoogleLink } from '@/lib/googleLink';
import { openTwoStepIfRequired } from '@/lib/twoStep';
import { nav } from '@/lib/nav';
import { ApiError, auth, GOOGLE_CLIENT_IDS, isApiConfigured } from '@/services/api';
import type { GoogleAuthPayload } from '@/services/api/auth';
import { connectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

// web: closes the Google popup and hands the result back to the page
WebBrowser.maybeCompleteAuthSession();

const inExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/** Why Google sign-in can't run here (null = it can). */
function unavailableReason(): string | null {
  if (!isApiConfigured) return 'Google sign-in needs the PingUp server (set EXPO_PUBLIC_API_URL).';
  if (!GOOGLE_CLIENT_IDS.web) return 'Google sign-in isn’t set up yet (EXPO_PUBLIC_GOOGLE_CLIENT_ID).';
  // Google only redirects to https / the app's own scheme — Expo Go's exp:// links can't receive it
  if (inExpoGo) return 'Google sign-in needs a development build of PingUp — in Expo Go, use your password or an email code.';
  if (Platform.OS === 'android' && !GOOGLE_CLIENT_IDS.android) return 'Google sign-in isn’t set up for Android yet (EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID).';
  return null;
}

function GoogleMark({ size = 18 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <Path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <Path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <Path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </Svg>
  );
}

function Shell({ onPress, busy, disabled, label = t('auth.continueWithGoogle'), busyLabel = t('auth.signingIn') }: { onPress: () => void; busy?: boolean; disabled?: boolean; label?: string; busyLabel?: string }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={busy || disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: !!busy, disabled: !!disabled }}
      style={({ pressed }) => ({
        height: 52, borderRadius: 26, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
        backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.borderStrong,
        opacity: disabled ? 0.55 : 1,
      })}
    >
      {busy ? <ActivityIndicator color={colors.text} /> : <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' }}><GoogleMark /></View>}
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }}>{busy ? busyLabel : label}</AppText>
    </Pressable>
  );
}

/** After any Google sign-in result (sign-in or link): profile, gates (consent / mobile), socket, next screen. */
export function useAfterGoogleSignIn() {
  const { toast, setProfile, setNeedsMobileSetup, setNeedsConsent } = useApp();
  return (r: GoogleAuthPayload) => {
    setProfile(r.user.name, r.user.about);
    setNeedsMobileSetup(r.needsMobileSetup);
    // new Google accounts never saw the signup form: accept the Terms / confirm age first
    const needsConsent = !!r.user.consent?.needsConsent;
    setNeedsConsent(needsConsent);
    connectSocket();
    if (r.passwordRemoved) toast(PASSWORD_REMOVED_MESSAGE);
    if (needsConsent) nav.replace('/consent');
    else if (r.needsMobileSetup) nav.replace('/complete-profile');
    else nav.home();
  };
}

/** Exchanges the Google ID token for a PingUp session and goes on (one-time mobile setup if needed). */
function useFinishGoogle(lock: FlightLock) {
  const { toast } = useApp();
  const after = useAfterGoogleSignIn();
  const [busy, setBusy] = useState(false);
  // the lock makes a duplicate response (or a second tap) exchange the token only once
  const finish = (idToken: string) => lock.run(async () => {
    setBusy(true);
    try {
      after(await auth.google(idToken));
    } catch (e) {
      // an unverified account already uses this email: never auto-linked — prove it first
      const pending = e instanceof ApiError ? pendingFromError(idToken, e) : null;
      if (openTwoStepIfRequired(e)) { /* the PIN screen takes over */ } else if (pending) {
        setPendingGoogleLink(pending);
        nav.push('/google-link');
      } else toast(e instanceof ApiError ? e.message : t('auth.googleFailed'));
      setBusy(false);
    }
  });
  return { busy, finish };
}

/** Google's ID-token prompt (no PingUp call): hands the token to `onIdToken`. */
function useGooglePrompt(onIdToken: (idToken: string) => void) {
  const { toast } = useApp();
  const promptLock = useFlightLock();
  // OpenID Connect ID token for our client ids — the server verifies signature, audience and expiry
  const [request, response, promptAsync] = Google.useIdTokenAuthRequest({
    webClientId: GOOGLE_CLIENT_IDS.web,
    androidClientId: GOOGLE_CLIENT_IDS.android || undefined,
    selectAccount: true,
  });
  // dev only: the redirect Google must send back to (native builds: app.pingup.mobile:/oauthredirect)
  useEffect(() => {
    if (__DEV__ && request) console.log(`[google] redirectUri=${request.redirectUri} env=${Constants.executionEnvironment}`);
  }, [request]);
  useEffect(() => {
    if (response?.type === 'success') {
      const idToken = response.params.id_token;
      if (idToken) onIdToken(idToken);
      else toast(t('auth.googleNoToken'));
    } else if (response?.type === 'error') toast(t('auth.googleInterrupted'));
  }, [response]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ready: !!request, prompt: () => void promptLock.run(() => promptAsync()) };
}

function LiveGoogleButton() {
  // separate locks: one Google prompt at a time, and one token exchange per sign-in
  const { busy, finish } = useFinishGoogle(useFlightLock());
  const { ready, prompt } = useGooglePrompt((t) => void finish(t));
  return <Shell busy={busy} disabled={!ready} onPress={prompt} />;
}

function LiveTokenButton({ label, busy, onIdToken }: { label: string; busy?: boolean; onIdToken: (idToken: string) => void }) {
  const { ready, prompt } = useGooglePrompt(onIdToken);
  return <Shell label={label} busyLabel={t('auth.linking')} busy={busy} disabled={!ready} onPress={prompt} />;
}

/** A Google button that only fetches an ID token (Settings › Sign-in methods › Link Google). */
export function GoogleIdTokenButton({ label, busy, onIdToken }: { label: string; busy?: boolean; onIdToken: (idToken: string) => void }) {
  const { toast } = useApp();
  const reason = unavailableReason();
  if (reason) return <Shell label={label} onPress={() => toast(reason)} />;
  return <LiveTokenButton label={label} busy={busy} onIdToken={onIdToken} />;
}

/** "Continue with Google" — runs in web and development / store builds; explains itself elsewhere. */
export function GoogleSignInButton() {
  const { toast } = useApp();
  const reason = unavailableReason();
  if (reason) return <Shell onPress={() => toast(reason)} />;
  return <LiveGoogleButton />;
}
