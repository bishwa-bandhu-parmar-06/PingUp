import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { AtSign, Check, Lock, Mail, User } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError, fillParts } from '@/components/AuthBits';
import { t, type TKey } from '@/i18n';
import { Button, Checkbox, Field } from '@/components/Controls';
import { GoogleSignInButton } from '@/components/GoogleSignIn';
import { DocLink } from '@/components/LegalText';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useFlightLock } from '@/lib/flightLock';
import { LEGAL_MIN_AGE, LEGAL_VERSION } from '@/lib/legal';
import { EmojiField } from '@/components/EmojiInput';
import { PhoneField } from '@/components/PhoneField';
import { indianMobileE164 } from '@/lib/phone';
import { LIMITS, passwordStrength, sanitizeName, validateEmail, validateMobile, validatePassword, validateUsername } from '@/lib/validation';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import { connectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** Demo-mode "already taken" list (with a backend, the live availability check is used instead). */
const TAKEN = ['priya', 'rohan', 'admin', 'vaanio', 'pingup', 'support', 'root'];
const LABELS: TKey[] = ['auth.strengthTooShort', 'auth.strengthWeak', 'auth.strengthOkay', 'auth.strengthGood', 'auth.strengthStrong'];
type Field4 = 'name' | 'username' | 'email' | 'mobile' | 'password';

/** 03 · Sign up — name, username (live check), email, mobile, password. No SMS: the mobile number is how friends find you. */
export default function Signup() {
  const { toast, setProfile } = useApp();
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [pw, setPw] = useState('');
  const [agree, setAgree] = useState(false);
  /** DPDP: Vaanio is 18+ only (no verifiable parental consent flow) */
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState(false);
  /** blocks a second tap before React re-renders (see lib/flightLock) */
  const lock = useFlightLock();
  const [serverErr, setServerErr] = useState<Partial<Record<Field4 | 'form', string>>>({});
  // live username availability (debounced, server-checked when a backend is configured)
  const [remote, setRemote] = useState<{ name: string; available: boolean; unchecked?: boolean } | null>(null);

  const s = passwordStrength(pw);
  const uname = username.trim().toLowerCase();
  const unameCheck = validateUsername(uname);
  const nameOk = sanitizeName(name).length >= LIMITS.displayName.min;
  const emailCheck = validateEmail(email);
  const mobileCheck = validateMobile(mobile);
  const pwCheck = validatePassword(pw);
  const available = unameCheck.ok && (isApiConfigured ? remote?.name === uname && remote.available : !TAKEN.includes(uname));
  const checking = isApiConfigured && unameCheck.ok && remote?.name !== uname;
  const valid = nameOk && available && emailCheck.ok && mobileCheck.ok && pwCheck.ok && agree && adult;

  useEffect(() => {
    if (!isApiConfigured || !unameCheck.ok) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      auth.availability({ username: uname }).then(
        (r) => { if (!cancelled) setRemote({ name: uname, available: r.username !== false }); },
        () => { if (!cancelled) setRemote({ name: uname, available: true, unchecked: true }); }, // offline: let the server decide on submit
      );
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [uname, unameCheck.ok]);

  const edit = (f: Field4, set: (v: string) => void) => (v: string) => {
    set(v);
    if (serverErr[f] || serverErr.form) setServerErr({});
  };

  const submit = () => lock.run(async () => {
    if (!valid || busy) return;
    if (!isApiConfigured) {
      setProfile(sanitizeName(name), '');
      router.push('/profile-setup');
      return;
    }
    setBusy(true);
    try {
      const r = await auth.signup({
        name: sanitizeName(name), username: uname, email: email.trim(), mobile: indianMobileE164(mobile) ?? mobile, password: pw,
        consent: { termsVersion: LEGAL_VERSION, ageConfirmed: true },
      });
      setPw('');
      setProfile(r.user.name, r.user.about);
      connectSocket();
      // a 6-digit code is on its way: confirm the address first (skippable), then the profile
      router.replace(r.emailVerificationSent === false ? '/profile-setup' : { pathname: '/verify-email', params: { next: 'profile-setup', email: r.user.email } });
    } catch (e) {
      if (e instanceof ApiError && e.isNetwork) toast(e.message);
      else if (e instanceof ApiError) {
        const fields = (['name', 'username', 'email', 'mobile', 'password'] as const).reduce<Partial<Record<Field4, string>>>((acc, f) => {
          const msg = e.fieldError(f);
          if (msg) acc[f] = msg;
          return acc;
        }, {});
        setServerErr(Object.keys(fields).length ? fields : { form: e.status === 429 ? t('auth.tooManySignups') : e.message });
      } else setServerErr({ form: t('auth.couldntCreateAccount') });
    } finally {
      setBusy(false);
    }
  });

  const unameHint = uname.length > 0
    ? serverErr.username ?? (!unameCheck.ok ? unameCheck.reason : checking ? t('auth.checking') : available ? (remote?.unchecked ? t('auth.usernameUnchecked') : t('auth.usernameAvailable', { username: uname })) : t('auth.usernameTaken', { username: uname }))
    : null;

  return (
    <Screen>
      <Header flat />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 16 }} keyboardShouldPersistTaps="handled">
          <AppText variant="h1">{t('auth.createYourAccount')}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8 }}>{t('auth.signupSubtitle')}</AppText>
          <View style={{ marginTop: 28, gap: 16 }}>
            <EmojiField
              label={t('auth.fullName')} icon={User} value={name} onChangeText={edit('name', setName)} placeholder={t('auth.fullNamePlaceholder')} autoCapitalize="words" autoComplete="name" textContentType="name" maxLength={LIMITS.displayName.max}
              hint={<FormError text={serverErr.name} />}
            />
            <Field
              label={t('auth.username')} icon={AtSign} value={username} onChangeText={edit('username', (v) => setUsername(v.replace(/\s/g, '').toLowerCase()))} placeholder={t('auth.usernamePlaceholder')} autoCapitalize="none" autoCorrect={false} autoComplete="username-new" maxLength={LIMITS.username.max}
              right={available && !remote?.unchecked && !serverErr.username ? <Check size={18} color={colors.success} strokeWidth={2.6} /> : null}
              hint={unameHint ? (
                <AppText variant="caption" color={available && !remote?.unchecked && !serverErr.username ? colors.success : remote?.unchecked ? colors.textSecondary : checking ? colors.textSecondary : colors.danger} style={{ marginTop: 6 }}>{unameHint}</AppText>
              ) : null}
            />
            <Field
              label={t('auth.email')} icon={Mail} value={email} onChangeText={edit('email', setEmail)} placeholder="you@email.com" autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" maxLength={LIMITS.email.max}
              hint={<FormError text={serverErr.email ?? (email.length > 0 && !emailCheck.ok ? emailCheck.reason : null)} />}
            />
            <PhoneField
              label={t('auth.mobileNumber')} value={mobile} onChangeDigits={edit('mobile', setMobile)}
              hint={
                serverErr.mobile || (mobile.length > 0 && !mobileCheck.ok)
                  ? <FormError text={serverErr.mobile ?? (!mobileCheck.ok ? mobileCheck.reason : null)} />
                  : <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 6 }}>{t('auth.mobileHintSignup')}</AppText>
              }
            />
            <Field
              label={t('auth.password')} icon={Lock} value={pw} onChangeText={edit('password', setPw)} password placeholder={t('auth.atLeastChars', { count: LIMITS.password.min })} autoComplete="new-password" textContentType="newPassword" autoCorrect={false} autoCapitalize="none" maxLength={LIMITS.password.max}
              hint={
                <View style={{ marginTop: 10 }}>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    {[0, 1, 2, 3].map((i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i < s ? colors.accentText : colors.border }} />)}
                  </View>
                  <AppText variant="caption" color={serverErr.password ? colors.danger : colors.textSecondary} style={{ marginTop: 6 }}>
                    {serverErr.password ?? (pw.length > 0 && !pwCheck.ok ? pwCheck.reason : t('auth.strengthHint', { strength: t(LABELS[s]) }))}
                  </AppText>
                </View>
              }
            />
          </View>
          <Pressable onPress={() => setAgree((a) => !a)} accessibilityRole="checkbox" accessibilityState={{ checked: agree }} style={{ flexDirection: 'row', gap: 12, marginTop: 22, alignItems: 'flex-start' }}>
            <Checkbox label={t('auth.agreeLegalPingUp', { terms: t('auth.docTerms'), guidelines: t('auth.docGuidelines'), privacy: t('auth.docPrivacy') })} value={agree} onChange={setAgree} />
            <AppText style={{ flex: 1, fontSize: 13.5, lineHeight: 19 }} color={colors.textSecondary}>
              {fillParts(t('auth.agreeLegalPingUp'), {
                terms: <DocLink doc="terms">{t('auth.docTerms')}</DocLink>,
                guidelines: <DocLink doc="guidelines">{t('auth.docGuidelines')}</DocLink>,
                privacy: <DocLink doc="privacy">{t('auth.docPrivacy')}</DocLink>,
              })}
            </AppText>
          </Pressable>
          <Pressable onPress={() => setAdult((a) => !a)} accessibilityRole="checkbox" accessibilityState={{ checked: adult }} style={{ flexDirection: 'row', gap: 12, marginTop: 14, alignItems: 'flex-start' }}>
            <Checkbox label={t('auth.confirmAge', { age: LEGAL_MIN_AGE })} value={adult} onChange={setAdult} />
            <AppText style={{ flex: 1, fontSize: 13.5, lineHeight: 19 }} color={colors.textSecondary}>
              {t('auth.confirmAge', { age: LEGAL_MIN_AGE })}
            </AppText>
          </Pressable>
          <FormError text={serverErr.form} />
          <Button title={busy ? t('auth.creatingAccount') : t('auth.createAccount')} disabled={!valid || busy} onPress={submit} style={{ marginTop: 28 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 20 }}>
            <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
            <AppText variant="caption" color={colors.textSecondary}>{t('auth.or')}</AppText>
            <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
          </View>
          <GoogleSignInButton />
          <View style={{ flexDirection: 'row', justifyContent: 'center', marginTop: 20 }}>
            <AppText color={colors.textSecondary} style={{ fontSize: 14 }}>{t('auth.alreadyHaveAccount')}</AppText>
            <Pressable onPress={() => router.back()} hitSlop={8} accessibilityRole="link">
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14, textDecorationLine: 'underline' }}>{t('auth.logIn')}</AppText>
            </Pressable>
          </View>
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
