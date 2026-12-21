import React, { useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { AtSign, KeyRound, Lock, LogOut, Mail, Phone, Smartphone, User } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError, ResendRow } from '@/components/AuthBits';
import { Button, Card, Field, Row, SectionLabel } from '@/components/Controls';
import { GoogleIdTokenButton } from '@/components/GoogleSignIn';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { useFlightLock } from '@/lib/flightLock';
import { nav } from '@/lib/nav';
import { EmojiField } from '@/components/EmojiInput';
import { PhoneField } from '@/components/PhoneField';
import { indianMobileE164, localDigits, prettyE164 } from '@/lib/phone';
import { useCooldown } from '@/lib/useCooldown';
import { isOtpCode, LIMITS, sanitizeName, validatePassword, validateUsername } from '@/lib/validation';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import type { SignInMethods } from '@/services/api/auth';
import { disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

type Editing = 'name' | 'username' | 'mobile' | 'password' | null;

function Badge({ text, tone }: { text: string; tone: 'ok' | 'warn' | 'muted' }) {
  const fg = tone === 'ok' ? '#4ADE80' : tone === 'warn' ? '#FBBF24' : colors.textSecondary;
  const bg = tone === 'ok' ? 'rgba(74,222,128,0.12)' : tone === 'warn' ? 'rgba(251,191,36,0.12)' : 'rgba(255,255,255,0.06)';
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: bg }}>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 12 }} color={fg}>{text}</AppText>
    </View>
  );
}

function Hint({ text, bad }: { text: string; bad?: boolean }) {
  return <AppText variant="caption" color={bad ? colors.danger : colors.textSecondary} style={{ marginTop: 6 }}>{text}</AppText>;
}

/** Inline editor under a row: a field or two, Save / Cancel, and the server's error. */
function Editor({ children, error, busy, canSave, onSave, onCancel, saveLabel = 'Save' }: {
  children: React.ReactNode; error: string | null; busy: boolean; canSave: boolean; onSave: () => void; onCancel: () => void; saveLabel?: string;
}) {
  return (
    <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
      {children}
      <FormError text={error} />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button title="Cancel" variant="secondary" onPress={onCancel} style={{ flex: 1 }} />
        <Button title={busy ? 'Saving…' : saveLabel} disabled={!canSave || busy} onPress={onSave} style={{ flex: 1 }} />
      </View>
    </View>
  );
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.isNetwork ? 'Can’t reach PingUp — check your connection.' : e.message) : fallback);

/**
 * Settings › Account › Sign-in methods — name, @username, password (set / change), email (verified?),
 * mobile, Google, and the one active device (single-device login) with Log out.
 */
export default function SignInMethodsScreen() {
  const { toast, setProfile, state } = useApp();
  const [m, setM] = useState<SignInMethods | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const lock = useFlightLock();
  const cooldown = useCooldown();

  // editor fields
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [available, setAvailable] = useState<{ name: string; ok: boolean } | null>(null);
  const [mobile, setMobile] = useState('');
  const [pwMode, setPwMode] = useState<'current' | 'code'>('current');
  const [currentPw, setCurrentPw] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [newPw, setNewPw] = useState('');

  const load = useCallback(async () => {
    if (!isApiConfigured) return;
    try {
      setM(await auth.methods());
      setLoadError(null);
    } catch (e) {
      setLoadError(errText(e, 'Couldn’t load your sign-in methods.'));
    }
  }, []);
  useEffect(() => {
    if (!isApiConfigured) return;
    let cancelled = false;
    auth.methods().then(
      (r) => { if (!cancelled) setM(r); },
      (e) => { if (!cancelled) setLoadError(errText(e, 'Couldn’t load your sign-in methods.')); },
    );
    return () => { cancelled = true; };
  }, []);

  const open = (what: Editing) => {
    setError(null);
    setEditing(what);
    if (!m) return;
    if (what === 'name') setName(m.name);
    if (what === 'username') { setUsername(m.username); setAvailable(null); }
    if (what === 'mobile') setMobile(localDigits(m.mobile));
    if (what === 'password') { setPwMode(m.hasPassword ? 'current' : 'code'); setCurrentPw(''); setCode(''); setCodeSent(false); setNewPw(''); }
  };
  const close = () => { setEditing(null); setError(null); setCurrentPw(''); setNewPw(''); setCode(''); };

  // live @username availability (debounced)
  const uname = username.trim().replace(/^@/, '').toLowerCase();
  const unameCheck = validateUsername(uname);
  useEffect(() => {
    if (editing !== 'username' || !unameCheck.ok || uname === m?.username) return;
    let cancelled = false;
    const t = setTimeout(() => {
      auth.availability({ username: uname }).then(
        (r) => { if (!cancelled) setAvailable({ name: uname, ok: r.username !== false }); },
        () => { if (!cancelled) setAvailable({ name: uname, ok: true }); },
      );
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [uname, editing, unameCheck.ok, m?.username]);

  const run = (fn: () => Promise<void>, fallback: string) => lock.run(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) setError('Too many attempts — wait a few minutes and try again.');
      else setError(errText(e, fallback));
    } finally {
      setBusy(false);
    }
  });

  const saveName = () => run(async () => {
    const clean = sanitizeName(name);
    const u = await auth.changeName(clean);
    setProfile(u.name, state.profile.about);
    toast('Name updated');
    close();
    await load();
  }, 'Couldn’t save your name.');

  const saveUsername = () => run(async () => {
    await auth.changeUsername(uname);
    toast(`You’re now @${uname}`);
    close();
    await load();
  }, 'Couldn’t change your username.');

  const e164 = indianMobileE164(mobile);
  const saveMobile = () => run(async () => {
    if (!e164) return;
    await auth.changeMobile(e164);
    toast('Mobile number updated');
    close();
    await load();
  }, 'Couldn’t change your mobile number.');

  const sendPwCode = () => run(async () => {
    if (cooldown.left > 0) return;
    const r = await auth.requestPasswordCode();
    setCodeSent(true);
    cooldown.start(r.resendAfterSeconds);
  }, 'Couldn’t send the code.');

  const pwCheck = validatePassword(newPw);
  const pwProofOk = pwMode === 'current' ? currentPw.length > 0 : isOtpCode(code);
  const savePassword = () => run(async () => {
    const had = !!m?.hasPassword;
    await auth.setPassword(newPw, pwMode === 'current' ? { currentPassword: currentPw } : { code });
    toast(had ? 'Password changed' : 'Password set — you can now log in with it');
    close();
    await load();
  }, 'Couldn’t save your password.');

  const [linking, setLinking] = useState(false);
  const linkGoogle = (idToken: string) => lock.run(async () => {
    setLinking(true);
    try {
      await auth.linkGoogleToMe(idToken);
      toast('Google account linked');
      await load();
    } catch (e) {
      toast(errText(e, 'Couldn’t link Google — try again.'));
    } finally {
      setLinking(false);
    }
  });

  const logout = () => {
    setConfirmLogout(false);
    disconnectSocket();
    void auth.logout();
    router.replace('/login');
  };

  if (!isApiConfigured) {
    return (
      <Screen>
        <Header title="Sign-in methods" />
        <AppText color={colors.textSecondary} style={{ padding: 24 }}>Sign-in methods need the PingUp server (demo mode).</AppText>
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title="Sign-in methods" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingTop: 8 }} keyboardShouldPersistTaps="handled">
          {!m ? (
            <View style={{ padding: 24, gap: 12 }}>
              <AppText color={colors.textSecondary}>{loadError ?? 'Loading…'}</AppText>
              {loadError ? <Button title="Try again" variant="secondary" onPress={() => void load()} /> : null}
            </View>
          ) : (
            <>
              <SectionLabel>Profile</SectionLabel>
              <Card>
                <Row icon={User} title="Name" subtitle={m.name} onPress={() => open('name')} />
                {editing === 'name' ? (
                  <Editor error={error} busy={busy} canSave={sanitizeName(name).length >= LIMITS.displayName.min && sanitizeName(name) !== m.name} onSave={saveName} onCancel={close}>
                    <EmojiField value={name} onChangeText={(t) => { setName(t); setError(null); }} placeholder="Your name" maxLength={LIMITS.displayName.max} autoFocus returnKeyType="done" onSubmitEditing={saveName} />
                  </Editor>
                ) : null}
                <Row icon={AtSign} title="Username" subtitle={`@${m.username}`} onPress={() => open('username')} />
                {editing === 'username' ? (
                  <Editor
                    error={error} busy={busy} onSave={saveUsername} onCancel={close}
                    canSave={unameCheck.ok && uname !== m.username && available?.name === uname && available.ok}
                  >
                    <Field
                      icon={AtSign} value={username} onChangeText={(t) => { setUsername(t); setError(null); }} autoCapitalize="none" autoCorrect={false}
                      maxLength={LIMITS.username.max + 1} autoFocus returnKeyType="done" onSubmitEditing={saveUsername}
                      hint={<Hint
                        text={!unameCheck.ok ? unameCheck.reason : uname === m.username ? 'This is your current username' : available?.name !== uname ? 'Checking…' : available.ok ? `@${uname} is available` : `@${uname} is taken`}
                        bad={!unameCheck.ok || (available?.name === uname && !available.ok)}
                      />}
                    />
                  </Editor>
                ) : null}
              </Card>

              <SectionLabel>Sign-in methods</SectionLabel>
              <Card>
                <Row
                  icon={Mail} title="Email" subtitle={m.email}
                  right={<Badge text={m.emailVerified ? 'Verified' : 'Not verified'} tone={m.emailVerified ? 'ok' : 'warn'} />}
                  onPress={m.emailVerified ? undefined : () => lock.run(async () => {
                    try {
                      const r = await auth.requestEmailVerification();
                      if (r.alreadyVerified) { await load(); return; }
                    } catch (e) {
                      if (!(e instanceof ApiError && e.status === 429)) { toast(errText(e, 'Couldn’t send a code.')); return; }
                    }
                    nav.push({ pathname: '/verify-email', params: { email: m.email } });
                  })}
                />
                <Row
                  icon={Lock} title={m.hasPassword ? 'Change password' : 'Set password'}
                  subtitle={m.hasPassword ? 'Log in with your email, username or mobile + password' : 'No password yet — you log in with Google or an email code'}
                  onPress={() => open('password')}
                />
                {editing === 'password' ? (
                  <Editor
                    error={error} busy={busy} onSave={savePassword} onCancel={close} saveLabel={m.hasPassword ? 'Change' : 'Set password'}
                    canSave={pwCheck.ok && pwProofOk}
                  >
                    {pwMode === 'current' ? (
                      <>
                        <Field label="Current password" icon={Lock} value={currentPw} onChangeText={(t) => { setCurrentPw(t); setError(null); }} password autoComplete="current-password" autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max} autoFocus />
                        <Button title="Forgot it? Use an email code" variant="text" onPress={() => { setPwMode('code'); setError(null); }} style={{ height: 36 }} />
                      </>
                    ) : !codeSent ? (
                      <Button title={busy ? 'Sending…' : `Email a code to ${m.email}`} variant="secondary" icon={Mail} disabled={busy || cooldown.left > 0} onPress={sendPwCode} />
                    ) : (
                      <>
                        <Field
                          label="6-digit code" icon={KeyRound} value={code} onChangeText={(t) => { setCode(t.replace(/\D/g, '').slice(0, 6)); setError(null); }}
                          placeholder="••••••" keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6} style={{ letterSpacing: 6, fontSize: 18 }}
                        />
                        <ResendRow secondsLeft={cooldown.left} busy={busy} onResend={sendPwCode} />
                      </>
                    )}
                    <Field
                      label="New password" icon={Lock} value={newPw} onChangeText={(t) => { setNewPw(t); setError(null); }} password autoComplete="new-password"
                      textContentType="newPassword" autoCapitalize="none" autoCorrect={false} maxLength={LIMITS.password.max}
                      hint={newPw ? <Hint text={pwCheck.ok ? 'Looks good' : pwCheck.reason} bad={!pwCheck.ok} /> : undefined}
                    />
                  </Editor>
                ) : null}
                <Row icon={Phone} title="Mobile number" subtitle={m.mobile ? prettyE164(m.mobile) : 'Not added'} onPress={() => open('mobile')} />
                {editing === 'mobile' ? (
                  <Editor error={error} busy={busy} onSave={saveMobile} onCancel={close} canSave={!!e164 && e164 !== m.mobile}>
                    <PhoneField
                      value={mobile} onChangeDigits={(t) => { setMobile(t); setError(null); }} autoFocus returnKeyType="done" onSubmitEditing={saveMobile}
                      hint={<Hint text={e164 ? `Saved as ${prettyE164(e164)}` : 'Indian mobile numbers only for now'} />}
                    />
                  </Editor>
                ) : null}
                <Row
                  leading={<View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.06)', alignItems: 'center', justifyContent: 'center' }}><AppText style={{ fontFamily: fonts.bold, fontSize: 17 }}>G</AppText></View>}
                  title="Google account"
                  subtitle={m.googleLinked ? 'Continue with Google works for this account' : `Link the Google account for ${m.email}`}
                  right={<Badge text={m.googleLinked ? 'Linked' : 'Not linked'} tone={m.googleLinked ? 'ok' : 'muted'} />}
                />
                {!m.googleLinked ? (
                  <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
                    <GoogleIdTokenButton label="Link Google" busy={linking} onIdToken={linkGoogle} />
                  </View>
                ) : null}
              </Card>

              <SectionLabel>Active device</SectionLabel>
              <Card>
                <Row
                  icon={Smartphone}
                  title={m.device.name ?? 'This phone'}
                  subtitle={`This device · signed in ${when(m.device.signedInAt)}`}
                  wrap
                />
                <Row icon={LogOut} title="Log out" subtitle="Sign out of PingUp on this phone" danger onPress={() => setConfirmLogout(true)} />
              </Card>
              {m.singleDevice ? (
                <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
                  PingUp keeps you signed in on one device at a time. Logging in on another phone signs this one out.
                </AppText>
              ) : null}
            </>
          )}
          <BottomInset />
        </ScrollView>
      </KeyboardAvoidingView>
      <ConfirmDialog
        visible={confirmLogout}
        title="Log out?"
        message="You’ll need to log in again to use PingUp on this phone."
        confirmLabel="Log out"
        onConfirm={logout}
        onCancel={() => setConfirmLogout(false)}
      />
    </Screen>
  );
}
