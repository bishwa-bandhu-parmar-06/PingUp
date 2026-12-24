import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Lock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError, ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { useEmojiInput } from '@/components/EmojiInput';
import { Header } from '@/components/Header';
import { PhoneField } from '@/components/PhoneField';
import { BottomInset, Screen } from '@/components/Screen';
import { setMyAccount, useMyAccount } from '@/lib/myAccount';
import { nav } from '@/lib/nav';
import { indianMobileE164, localDigits } from '@/lib/phone';
import { useCooldown } from '@/lib/useCooldown';
import { isOtpCode, LIMITS, sanitizeName, validateEmail, validateMobile, validateUsername } from '@/lib/validation';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

type FieldId = 'name' | 'username' | 'mobile' | 'email';
/** title, label, help and length limit for each field (read at render so the language can change) */
const copy = (f: FieldId): { title: string; label: string; help: string; max: number } => ({
  name: { title: t('prefs.profileName'), label: t('prefs.profileYourName'), help: t('prefs.profileNameHelp'), max: LIMITS.displayName.max },
  username: { title: t('prefs.profileUsername'), label: t('prefs.profileUsername'), help: t('prefs.profileUsernameHelp'), max: 24 },
  mobile: { title: t('prefs.profilePhone'), label: t('prefs.profilePhoneNumber'), help: t('prefs.profileMobileHelp'), max: 10 },
  email: { title: t('prefs.profileEmail'), label: t('prefs.profileEmailAddress'), help: t('prefs.profileEmailHelp'), max: LIMITS.email.max },
})[f];
const errText = (e: unknown, fallback: string) =>
  e instanceof ApiError ? (e.status === 429 ? t('prefs.profileTooMany') : e.isNetwork ? t('prefs.profileNoReach') : e.message) : fallback;

/** A WhatsApp-style outlined box with its label sitting on the border, a counter and help text. */
function OutlinedInput({ label, value, onChangeText, max, focus, right, inputRef, ...rest }: React.ComponentProps<typeof TextInput> & { label: string; max: number; focus?: boolean; right?: React.ReactNode; inputRef?: React.Ref<React.ComponentRef<typeof TextInput>> }) {
  return (
    <View>
      <View style={{ borderWidth: 2, borderColor: focus === false ? colors.border : colors.accentText, borderRadius: 14, paddingHorizontal: 16, minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <AppText variant="caption" color={colors.text} style={{ position: 'absolute', top: -10, left: 12, paddingHorizontal: 6, backgroundColor: colors.bg, fontFamily: fonts.medium }}>{label}</AppText>
        <TextInput
          {...rest}
          ref={inputRef}
          value={value}
          onChangeText={onChangeText}
          maxLength={max}
          placeholderTextColor={colors.textTertiary}
          selectionColor={colors.accentText}
          style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 17, paddingVertical: 14 }}
        />
        {right}
      </View>
      <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'right', marginTop: 8, marginRight: 4 }}>{(value ?? '').length}/{max}</AppText>
    </View>
  );
}

/** Edit profile details › one field per page: name, username, phone or email (email is confirmed with a code sent to the new address). */
export default function EditField() {
  const { field: raw } = useLocalSearchParams<{ field?: string }>();
  const field: FieldId = raw === 'username' || raw === 'mobile' || raw === 'email' ? raw : 'name';
  const c = copy(field);
  const { state, setProfile, toast } = useApp();
  const acc = useMyAccount();
  const initial = field === 'name' ? state.profile.name : field === 'username' ? acc?.username ?? '' : field === 'mobile' ? localDigits(acc?.mobile) : acc?.email ?? '';
  const [value, setValue] = useState(initial);
  const [touched, setTouched] = useState(false);
  const shown = touched ? value : initial; // the account loads after the page opens
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [available, setAvailable] = useState<{ name: string; ok: boolean } | null>(null);
  // email: step 2 = the code sent to `sentTo`
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const cooldown = useCooldown('edit-field', value);
  // email, before that: proof it's really me — the password, or a code sent to the current address
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [forgot, setForgot] = useState(false);
  const [password, setPassword] = useState('');
  const [proving, setProving] = useState(false);
  const proofCooldown = useCooldown('edit-field-proof');
  useEffect(() => {
    if (field !== 'email' || !isApiConfigured) return;
    let live = true;
    // offline: ask for the password (the usual case); the server checks either way
    auth.methods().then((r) => { if (live) setHasPassword(r.hasPassword); }, () => { if (live) setHasPassword(true); });
    return () => { live = false; };
  }, [field]);
  const usePassword = hasPassword !== false && !forgot;

  const change = (v: string) => { setTouched(true); setValue(v); setError(null); };
  const { ref: emojiRef, inputProps: emojiProps, button: emojiButton, panel: emojiPanel } = useEmojiInput(touched ? value : initial, change, { max: c.max });
  const withEmoji = field === 'name';
  const uname = shown.trim().replace(/^@/, '').toLowerCase();
  const email = shown.trim().toLowerCase();
  const e164 = field === 'mobile' ? indianMobileE164(shown) : undefined;

  const check = (() => {
    if (field === 'name') return sanitizeName(shown) ? null : t('prefs.profileNameInvalid');
    if (field === 'username') {
      const v = validateUsername(uname);
      if (!v.ok) return v.reason;
      if (available?.name === uname && !available.ok) return t('prefs.profileTaken', { name: uname });
      return null;
    }
    if (field === 'mobile') { const m = validateMobile(shown); return m.ok ? null : m.reason; }
    const v = validateEmail(email);
    return v.ok ? null : v.reason;
  })();
  const unchanged = field === 'name' ? sanitizeName(shown) === state.profile.name
    : field === 'username' ? uname === acc?.username
    : field === 'mobile' ? e164 === acc?.mobile
    : email === acc?.email?.toLowerCase();

  // live @username availability (debounced)
  useEffect(() => {
    if (field !== 'username' || !isApiConfigured || !validateUsername(uname).ok || uname === acc?.username) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      auth.availability({ username: uname }).then(
        (r) => { if (!cancelled) setAvailable({ name: uname, ok: r.username !== false }); },
        () => undefined,
      );
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [field, uname, acc?.username]);

  const run = async (fn: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(errText(e, fallback)); } finally { setBusy(false); }
  };

  const save = () => {
    if (check || unchanged) return unchanged ? nav.back() : undefined;
    if (field === 'name') {
      setProfile(shown, state.profile.about);
      // offline the change is queued (and rolled back to the server's name if it's refused later):
      // don't claim it's done yet
      toast(state.live && !state.online ? t('prefs.profileSavedOffline') : t('prefs.profileNameUpdated'));
      return nav.back();
    }
    if (!isApiConfigured) return toast(t('prefs.profileNeedsConnection'));
    if (field === 'username') return void run(async () => {
      const r = await auth.changeUsername(uname);
      setMyAccount(r.user);
      toast(t('prefs.profileNowUser', { name: uname }));
      nav.back();
    }, t('prefs.profileUsernameFailed'));
    if (field === 'mobile') return void run(async () => {
      const r = await auth.changeMobile(e164!);
      setMyAccount(r.user);
      toast(t('prefs.profilePhoneUpdated'));
      nav.back();
    }, t('prefs.profilePhoneFailed'));
    if (usePassword) return password ? void sendCode(email, { currentPassword: password }) : setError(t('prefs.profileEnterPassword'));
    return void sendProofCode();
  };

  const sendProofCode = () => run(async () => {
    // a code sent a moment ago still works: go straight to entering it
    if (proofCooldown.left <= 0) proofCooldown.start((await auth.requestEmailProofCode()).resendAfterSeconds);
    setCode('');
    setProving(true);
  }, t('prefs.profileSendCodeFailed'));

  const sendCode = (to: string, proof: { currentPassword: string } | { currentCode: string }) => run(async () => {
    if (cooldown.left > 0 && sentTo === to) return;
    const r = await auth.requestEmailChange(to, proof);
    setProving(false);
    setSentTo(to);
    setCode('');
    cooldown.start(r.resendAfterSeconds);
    toast(r.sent ? t('prefs.profileCodeSentTo', { email: to }) : t('prefs.profileCodeRecent'));
  }, t('prefs.profileSendCodeFailed'));

  const resend = () => {
    if (!sentTo) return;
    if (usePassword) return void sendCode(sentTo, { currentPassword: password });
    // the code from the current address works once: confirm it's me again
    setSentTo(null);
    void sendProofCode();
  };

  const verify = () => sentTo && isOtpCode(code) && void run(async () => {
    const r = await auth.confirmEmailChange(sentTo, code);
    setMyAccount(r.user);
    toast(t('prefs.profileEmailChanged'));
    nav.back();
  }, t('prefs.profileVerifyFailed'));

  if (field === 'email' && proving) {
    const confirm = () => { if (isOtpCode(code)) void sendCode(email, { currentCode: code }); };
    const proofIntro = t('prefs.profileProofIntro').split('{email}');
    return (
      <Screen>
        <Header title={t('prefs.profileConfirmYou')} back={() => { setProving(false); setCode(''); setError(null); }} />
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 24, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
            <AppText style={{ fontSize: 15, lineHeight: 22 }} color={colors.textSecondary}>
              {proofIntro[0]}<AppText style={{ fontFamily: fonts.semibold }}>{acc?.email}</AppText>{proofIntro[1]}
            </AppText>
            <View style={{ marginTop: 28 }}>
              <OutlinedInput label={t('prefs.profileCodeLabel')} value={code} onChangeText={(v) => { setCode(v.replace(/\D/g, '')); setError(null); }} max={6}
                keyboardType="number-pad" autoFocus textContentType="oneTimeCode" autoComplete="one-time-code" onSubmitEditing={confirm} />
            </View>
            <FormError text={error} />
            <ResendRow secondsLeft={proofCooldown.left} busy={busy} onResend={() => void sendProofCode()} />
            <View style={{ flex: 1 }} />
            <Button title={busy ? t('prefs.profileChecking') : t('common.continue')} onPress={confirm} disabled={!isOtpCode(code) || busy} style={{ marginTop: 24 }} />
            <BottomInset extra={12} />
          </ScrollView>
        </KeyboardAvoidingView>
      </Screen>
    );
  }

  if (field === 'email' && sentTo) {
    const verifyIntro = t('prefs.profileVerifyIntro').split('{email}');
    return (
      <Screen>
        <Header title={t('prefs.profileVerifyEmail')} back={() => { setSentTo(null); setCode(''); setError(null); }} />
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 24, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
            <AppText style={{ fontSize: 15, lineHeight: 22 }} color={colors.textSecondary}>
              {verifyIntro[0]}<AppText style={{ fontFamily: fonts.semibold }}>{sentTo}</AppText>{verifyIntro[1]}
            </AppText>
            <View style={{ marginTop: 28 }}>
              <OutlinedInput label={t('prefs.profileCodeLabel')} value={code} onChangeText={(v) => { setCode(v.replace(/\D/g, '')); setError(null); }} max={6}
                keyboardType="number-pad" autoFocus textContentType="oneTimeCode" autoComplete="one-time-code" onSubmitEditing={() => void verify()} />
            </View>
            <FormError text={error} />
            <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={resend} />
            <View style={{ flex: 1 }} />
            <Button title={busy ? t('prefs.profileVerifying') : t('prefs.profileVerify')} onPress={() => void verify()} disabled={!isOtpCode(code) || busy} style={{ marginTop: 24 }} />
            <BottomInset extra={12} />
          </ScrollView>
        </KeyboardAvoidingView>
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title={c.title} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 24, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
          {field === 'mobile' ? (
            <PhoneField outlined label={c.label} value={shown} onChangeDigits={change} autoFocus onSubmitEditing={save}
              hint={<AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'right', marginTop: 8, marginRight: 4 }}>{shown.length}/10</AppText>} />
          ) : (
          <OutlinedInput
            label={c.label}
            value={shown}
            onChangeText={change}
            max={c.max}
            autoFocus
            autoCapitalize={field === 'name' ? 'words' : 'none'}
            autoCorrect={field === 'name'}
            keyboardType={field === 'email' ? 'email-address' : 'default'}
            autoComplete={field === 'name' ? 'name' : field === 'email' ? 'email' : 'username'}
            onSubmitEditing={save}
            {...(withEmoji ? { inputRef: emojiRef, right: emojiButton, ...emojiProps } : {})}
          />
          )}
          {withEmoji ? emojiPanel : null}
          {touched && check ? <FormError text={check} /> : null}
          {field === 'username' && !check && available?.name === uname && available.ok && !unchanged ? (
            <AppText variant="caption" color={colors.success} style={{ marginTop: 6 }}>{t('prefs.profileAvailable', { name: uname })}</AppText>
          ) : null}
          {field === 'email' && !unchanged && !check ? (usePassword ? (
            <View style={{ marginTop: 16 }}>
              <Field label={t('prefs.profileCurrentPassword')} icon={Lock} value={password} onChangeText={(v) => { setPassword(v); setError(null); }} password
                autoComplete="current-password" autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max} returnKeyType="done" onSubmitEditing={save} />
              <Button title={t('prefs.profileForgot')} variant="text" onPress={() => { setForgot(true); setError(null); }} />
            </View>
          ) : (
            <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 10 }}>{t('prefs.profileProofNote', { email: acc?.email ?? '' })}</AppText>
          )) : null}
          <FormError text={error} />
          <AppText style={{ fontSize: 15, lineHeight: 22, marginTop: 14 }} color={colors.textSecondary}>{c.help}</AppText>
          {field === 'email' && acc?.email && !acc.emailVerified && unchanged ? (
            <AppText variant="caption" color={colors.danger} style={{ marginTop: 10 }}>{t('prefs.profileNotVerifiedNote')}</AppText>
          ) : null}
          <View style={{ flex: 1, minHeight: 24 }} />
          <Button title={busy ? t('prefs.profileSaving') : field === 'email' && !unchanged ? t('prefs.profileSendCode') : t('common.save')} onPress={save} disabled={busy || !!check || (!acc && field !== "name")} />
          <BottomInset extra={12} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
