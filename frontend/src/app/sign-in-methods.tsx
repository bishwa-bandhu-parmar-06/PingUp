import React, { useCallback, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { AtSign, ChevronRight, Lock, LogOut, Mail, Phone, Smartphone, User } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Card, Row, SectionLabel } from '@/components/Controls';
import { GoogleIdTokenButton } from '@/components/GoogleSignIn';
import { PasskeysCard } from '@/components/PasskeysCard';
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
import { fmtDate, t } from '@/i18n';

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

const when = (iso: string | null) => (iso ? fmtDate(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? (e.isNetwork ? t('privacy.cantReach') : e.message) : fallback);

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
      setLoadError(errText(e, t('privacy.methodsLoadFailed')));
    }
  }, []);
  // on every visit: back from an edit page the rows must show what was just saved
  useFocusEffect(useCallback(() => {
    if (!isApiConfigured) return;
    let cancelled = false;
    auth.methods().then(
      (r) => { if (!cancelled) setM(r); },
      (e) => { if (!cancelled) setLoadError(errText(e, t('privacy.methodsLoadFailed'))); },
    );
    return () => { cancelled = true; };
  }, []));

  const [linking, setLinking] = useState(false);
  const linkGoogle = (idToken: string) => lock.run(async () => {
    setLinking(true);
    try {
      await auth.linkGoogleToMe(idToken);
      toast(t('privacy.googleLinked'));
      await load();
    } catch (e) {
      toast(errText(e, t('privacy.googleLinkFailed')));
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
        <Header title={t('privacy.signInMethods')} />
        <AppText color={colors.textSecondary} style={{ padding: 24 }}>{t('privacy.methodsNeedServer')}</AppText>
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title={t('privacy.signInMethods')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        {!m ? (
          <View style={{ padding: 24, gap: 12 }}>
            <AppText color={colors.textSecondary}>{loadError ?? t('common.loading')}</AppText>
            {loadError ? <Button title={t('common.tryAgain')} variant="secondary" onPress={() => void load()} /> : null}
          </View>
        ) : (
          <>
            <SectionLabel>{t('privacy.profile')}</SectionLabel>
            <Card>
              <Row icon={User} title={t('privacy.name')} subtitle={state.profile.name || m.name} right={chevron} onPress={edit('name')} />
              <Row icon={AtSign} title={t('privacy.username')} subtitle={`@${m.username}`} right={chevron} onPress={edit('username')} />
            </Card>

            <SectionLabel>{t('privacy.signInMethods')}</SectionLabel>
            <Card>
              <Row
                icon={Mail} title={t('privacy.email')} subtitle={m.email}
                right={<Badge text={m.emailVerified ? t('privacy.verified') : t('privacy.notVerified')} tone={m.emailVerified ? 'ok' : 'warn'} />}
                onPress={m.emailVerified ? edit('email') : () => lock.run(async () => {
                  try {
                    const r = await auth.requestEmailVerification();
                    if (r.alreadyVerified) { await load(); return; }
                  } catch (e) {
                    if (!(e instanceof ApiError && e.status === 429)) { toast(errText(e, t('privacy.codeSendFailedShort'))); return; }
                  }
                  nav.push({ pathname: '/verify-email', params: { email: m.email } });
                })}
              />
              <Row
                icon={Lock} title={m.hasPassword ? t('privacy.changePassword') : t('privacy.setPassword')}
                subtitle={m.hasPassword ? t('privacy.passwordSubHas') : t('privacy.passwordSubNone')}
                right={chevron}
                onPress={() => nav.push('/set-password')}
              />
              <Row icon={Phone} title={t('privacy.mobileNumber')} subtitle={m.mobile ? prettyE164(m.mobile) : t('privacy.notAdded')} right={chevron} onPress={edit('mobile')} />
              <Row
                leading={<View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: colors.iconTile, alignItems: 'center', justifyContent: 'center' }}><AppText style={{ fontFamily: fonts.bold, fontSize: 17 }}>G</AppText></View>}
                title={t('privacy.googleAccount')}
                subtitle={m.googleLinked ? t('privacy.googleLinkedSub') : t('privacy.googleLinkSub', { email: m.email })}
                right={<Badge text={m.googleLinked ? t('privacy.linked') : t('privacy.notLinked')} tone={m.googleLinked ? 'ok' : 'muted'} />}
              />
              {!m.googleLinked ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
                  <GoogleIdTokenButton label={t('privacy.linkGoogle')} busy={linking} onIdToken={linkGoogle} />
                </View>
              ) : null}
            </Card>

            {m.passkeysAvailable ? <PasskeysCard /> : null}

            <SectionLabel>{t('privacy.activeDevice')}</SectionLabel>
            <Card>
              <Row
                icon={Smartphone}
                title={m.device.name ?? t('privacy.thisPhone')}
                subtitle={t('privacy.deviceSignedIn', { when: when(m.device.signedInAt) })}
                wrap
              />
              <Row icon={LogOut} title={t('privacy.logOut')} subtitle={t('privacy.logOutSub')} danger onPress={() => setConfirmLogout(true)} />
            </Card>
            {m.singleDevice ? (
              <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
                {t('privacy.singleDeviceNote')}
              </AppText>
            ) : null}
          </>
        )}
        <BottomInset />
      </ScrollView>
      <ConfirmDialog
        visible={confirmLogout}
        title={t('privacy.logOutTitle')}
        message={t('privacy.logOutMsg')}
        confirmLabel={t('privacy.logOut')}
        onConfirm={logout}
        onCancel={() => setConfirmLogout(false)}
      />
    </Screen>
  );
}
