import React, { useCallback, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { AtSign, ChevronRight, Lock, LogOut, Mail, Phone, Smartphone, User } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Card, Row, SectionLabel } from '@/components/Controls';
import { GoogleIdTokenButton } from '@/components/GoogleSignIn';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { logOutThisPhone } from '@/components/LogoutDialog';
import { useFlightLock } from '@/lib/flightLock';
import { nav } from '@/lib/nav';
import { prettyE164 } from '@/lib/phone';
import { ApiError, auth, isApiConfigured } from '@/services/api';
import type { SignInMethods } from '@/services/api/auth';
import { useApp } from '@/store/AppStore';
import { colors, fonts, readableOn } from '@/theme';

function Badge({ text, tone }: { text: string; tone: 'ok' | 'warn' | 'muted' }) {
  // the tinted pill sits on a card: keep the label readable in Light as well as Dark
  const fg = tone === 'ok' ? readableOn('#4ADE80', colors.surface) : tone === 'warn' ? readableOn('#FBBF24', colors.surface) : colors.textSecondary;
  const bg = tone === 'ok' ? 'rgba(74,222,128,0.12)' : tone === 'warn' ? 'rgba(251,191,36,0.12)' : colors.iconTile;
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: bg }}>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 12 }} color={fg}>{text}</AppText>
    </View>
  );
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.isNetwork ? 'Can’t reach PingUp — check your connection.' : e.message) : fallback);

/** Settings › Account › Sign-in methods — name, @username, password (set / change), email (verified?), mobile,
 *  Google, and the one active device (single-device login) with Log out. Each opens its own page. */
export default function SignInMethodsScreen() {
  const { toast, state } = useApp();
  const [m, setM] = useState<SignInMethods | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const lock = useFlightLock();
  const chevron = <ChevronRight size={18} color={colors.textSecondary} />;
  const edit = (field: 'name' | 'username' | 'email' | 'mobile') => () => nav.push({ pathname: '/edit-field', params: { field } });

  const load = useCallback(async () => {
    if (!isApiConfigured) return;
    try {
      setM(await auth.methods());
      setLoadError(null);
    } catch (e) {
      setLoadError(errText(e, 'Couldn’t load your sign-in methods.'));
    }
  }, []);
  // on every visit: back from an edit page the rows must show what was just saved
  useFocusEffect(useCallback(() => {
    if (!isApiConfigured) return;
    let cancelled = false;
    auth.methods().then(
      (r) => { if (!cancelled) setM(r); },
      (e) => { if (!cancelled) setLoadError(errText(e, 'Couldn’t load your sign-in methods.')); },
    );
    return () => { cancelled = true; };
  }, []));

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

  // the same log out as Settings › Account (forgets the App lock PIN and this account's privacy copy; chats stay)
  const logout = () => {
    setConfirmLogout(false);
    void logOutThisPhone(false, toast);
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
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        {!m ? (
          <View style={{ padding: 24, gap: 12 }}>
            <AppText color={colors.textSecondary}>{loadError ?? 'Loading…'}</AppText>
            {loadError ? <Button title="Try again" variant="secondary" onPress={() => void load()} /> : null}
          </View>
        ) : (
          <>
            <SectionLabel>Profile</SectionLabel>
            <Card>
              <Row icon={User} title="Name" subtitle={state.profile.name || m.name} right={chevron} onPress={edit('name')} />
              <Row icon={AtSign} title="Username" subtitle={`@${m.username}`} right={chevron} onPress={edit('username')} />
            </Card>

            <SectionLabel>Sign-in methods</SectionLabel>
            <Card>
              <Row
                icon={Mail} title="Email" subtitle={m.email}
                right={<Badge text={m.emailVerified ? 'Verified' : 'Not verified'} tone={m.emailVerified ? 'ok' : 'warn'} />}
                onPress={m.emailVerified ? edit('email') : () => lock.run(async () => {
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
                right={chevron}
                onPress={() => nav.push('/set-password')}
              />
              <Row icon={Phone} title="Mobile number" subtitle={m.mobile ? prettyE164(m.mobile) : 'Not added'} right={chevron} onPress={edit('mobile')} />
              <Row
                leading={<View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: colors.iconTile, alignItems: 'center', justifyContent: 'center' }}><AppText style={{ fontFamily: fonts.bold, fontSize: 17 }}>G</AppText></View>}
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
