import React, { useEffect, useState } from 'react';
import { Image, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { AtSign, ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { Logo } from '@/components/Logo';
import { BottomInset, Screen } from '@/components/Screen';
import { useFlightLock } from '@/lib/flightLock';
import { nav } from '@/lib/nav';
import { useOnboardingBack } from '@/lib/onboardingBack';
import { privacy } from '@/lib/privacySettings';
import { PhoneField } from '@/components/PhoneField';
import { indianMobileE164, prettyE164 } from '@/lib/phone';
import { LIMITS, validateUsername } from '@/lib/validation';
import { api, ApiError, auth, isApiConfigured, type ApiUser } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { goToLogin } from '@/components/leaveGuard';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

function Hint({ text, bad }: { text: string; bad?: boolean }) {
  return <AppText variant="caption" color={bad ? colors.danger : colors.textSecondary} style={{ marginTop: 6 }}>{text}</AppText>;
}

/** Who this account is (from Google): photo, name and email — so "Create account" isn't a blank form. */
function GoogleIdentity({ me }: { me: ApiUser | null }) {
  if (!me) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 24, padding: 14, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
      {me.avatarUrl ? (
        <Image source={{ uri: me.avatarUrl }} style={{ width: 48, height: 48, borderRadius: 24 }} accessibilityIgnoresInvertColors />
      ) : (
        <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 18 }}>{me.name.slice(0, 1).toUpperCase()}</AppText>
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{me.name}</AppText>
        <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{me.email} · @{me.username}</AppText>
      </View>
    </View>
  );
}

/** Shown once after a first Google sign-in: add a mobile number (so friends who have it saved can find you — no SMS
 *  code) and optionally pick a different @username. */
export default function CompleteProfile() {
  const { toast, setNeedsMobileSetup } = useApp();
  const [mobile, setMobile] = useState('');
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  /** blocks a second tap before React re-renders (see lib/flightLock) */
  const lock = useFlightLock();
  useOnboardingBack(); // a gate screen: back leaves the app rather than flickering back here
  const [error, setError] = useState<{ field?: 'mobile' | 'username'; text: string } | null>(null);
  const [me, setMe] = useState<ApiUser | null>(null);
  useEffect(() => {
    if (isApiConfigured) void api.request<ApiUser>('/users/me').then(setMe).catch(() => {});
  }, []);

  const e164 = indianMobileE164(mobile);
  const userCheck = username.trim() ? validateUsername(username.replace(/^@/, '')) : ({ ok: true } as const);
  const valid = !!e164 && userCheck.ok;

  const submit = () => lock.run(async () => {
    if (!valid || busy || !e164) return;
    setBusy(true);
    setError(null);
    try {
      await auth.completeProfile(e164, username.trim() ? username.trim().replace(/^@/, '').toLowerCase() : undefined);
      setNeedsMobileSetup(false);
      toast(t('auth.allSet'));
      nav.replace('/chats');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'mobile_taken') setError({ field: 'mobile', text: t('auth.mobileTaken') });
      else if (e instanceof ApiError && e.code === 'username_taken') setError({ field: 'username', text: t('auth.usernameTakenTryAnother') });
      else if (e instanceof ApiError && e.status === 429) setError({ text: t('auth.tooManyAttempts') });
      else setError({ text: e instanceof ApiError ? e.message : t('auth.couldntSave') });
    } finally {
      setBusy(false);
    }
  });

  const logOut = () => {
    disconnectSocket();
    if (isApiConfigured) void auth.logout();
    setNeedsMobileSetup(false);
    // don't carry this account's cached privacy choices over to the next sign-in
    privacy.reset();
    goToLogin();
  };

  return (
    <Screen>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingTop: 28 }} keyboardShouldPersistTaps="handled">
          <Logo size={54} />
          <AppText variant="h1" style={{ marginTop: 32 }}>{t('auth.createPingUpAccount')}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8 }}>
            {t('auth.googleIntro')}
          </AppText>
          <GoogleIdentity me={me} />

          <View style={{ marginTop: 32, gap: 16 }}>
            <PhoneField
              label={t('auth.mobileNumber')} value={mobile}
              onChangeDigits={(v) => { setMobile(v); setError(null); }}
              hint={<Hint text={error?.field === 'mobile' ? error.text : e164 ? t('auth.savedAs', { number: prettyE164(e164) }) : t('auth.indianOnly')} bad={error?.field === 'mobile'} />}
              autoFocus returnKeyType="next"
            />
            <Field
              label={t('auth.usernameOptional')} icon={AtSign} value={username}
              onChangeText={(v) => { setUsername(v); setError(null); }}
              placeholder={t('auth.keepPicked')} autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.username.max + 1}
              hint={<Hint text={error?.field === 'username' ? error.text : !userCheck.ok ? userCheck.reason : t('auth.findByUsername')} bad={error?.field === 'username' || !userCheck.ok} />}
              returnKeyType="go" onSubmitEditing={submit}
            />
          </View>
          <FormError text={error && !error.field ? error.text : null} />

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 20, padding: 14, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
            <ShieldCheck size={18} color={colors.accentText} />
            <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1 }}>
              {t('auth.noSmsNote')}
            </AppText>
          </View>

          <Button title={busy ? t('auth.saving') : t('common.continue')} disabled={!valid || busy} onPress={submit} style={{ marginTop: 28 }} />
          <View style={{ flex: 1, minHeight: 24 }} />
          <Pressable onPress={logOut} hitSlop={8} accessibilityRole="button" style={{ alignSelf: 'center', paddingVertical: 16 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.textSecondary}>{t('auth.useDifferentAccount')}</AppText>
          </Pressable>
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
