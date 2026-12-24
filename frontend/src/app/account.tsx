import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { AtSign, ChevronRight, KeyRound, LogOut, Mail, Phone, ShieldCheck, Trash2 } from 'lucide-react-native';
import { Card, Row } from '@/components/Controls';
import { Header } from '@/components/Header';
import { LogoutDialog } from '@/components/LogoutDialog';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { nav } from '@/lib/nav';
import { useMyAccount } from '@/lib/myAccount';
import { prettyE164 } from '@/lib/phone';
import { privacy } from '@/lib/privacySettings';
import { auth, isApiConfigured } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { goToLogin } from '@/components/leaveGuard';
import { colors } from '@/theme';
import { t } from '@/i18n';

/** Settings › Account — email, username, phone number (each opens its edit page) and Log out, then sign-in methods,
 *  sign out everywhere and delete account. */
export default function Account() {
  const { toast } = useApp();
  const [logoutAll, setLogoutAll] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const chevron = <ChevronRight size={18} color={colors.textSecondary} />;
  // the same cache the Profile pages use, so an edit shows here at once when you come back
  const acc = useMyAccount();
  const loading = isApiConfigured ? t('common.loading') : t('privacy.demoMode');
  const edit = (field: 'email' | 'username' | 'mobile') => () => nav.push({ pathname: '/edit-field', params: { field } });

  return (
    <Screen>
      <Header title={t('privacy.account')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row
            icon={Mail}
            title={t('privacy.emailAddress')}
            subtitle={acc ? (acc.email ? (acc.emailVerified ? acc.email : t('privacy.emailNotVerified', { email: acc.email })) : t('privacy.addEmail')) : loading}
            right={chevron}
            onPress={edit('email')}
          />
          <Row icon={AtSign} title={t('privacy.username')} subtitle={acc ? (acc.username ? `@${acc.username}` : t('privacy.addUsername')) : loading} right={chevron} onPress={edit('username')} />
          <Row icon={Phone} title={t('privacy.changePhone')} subtitle={acc ? (acc.mobile ? prettyE164(acc.mobile) : t('privacy.addPhone')) : loading} right={chevron} onPress={edit('mobile')} />
          <Row icon={LogOut} title={t('privacy.logOut')} danger onPress={() => setLogoutOpen(true)} />
        </Card>
        <Card style={{ marginTop: 16 }}>
          <Row icon={KeyRound} title={t('privacy.signInMethods')} subtitle={t('privacy.signInMethodsSub')} right={chevron} onPress={() => nav.push('/sign-in-methods')} />
          {isApiConfigured ? <Row icon={ShieldCheck} title={t('privacy.twoStep')} subtitle={t('privacy.twoStepSub')} right={chevron} onPress={() => nav.push('/two-step')} /> : null}
        </Card>
        <Card style={{ marginTop: 16 }}>
          {isApiConfigured ? <Row icon={LogOut} title={t('privacy.logoutAll')} subtitle={t('privacy.logoutAllSub')} onPress={() => setLogoutAll(true)} /> : null}
          <Row icon={Trash2} title={t('privacy.deleteMyAccount')} subtitle={t('privacy.deleteMyAccountSub')} danger onPress={() => nav.push('/delete-account')} />
        </Card>
        <BottomInset />
      </ScrollView>
      <LogoutDialog visible={logoutOpen} onClose={() => setLogoutOpen(false)} />
      <ConfirmDialog
        visible={logoutAll}
        title={t('privacy.logoutAllTitle')}
        message={t('privacy.logoutAllMsg')}
        confirmLabel={t('privacy.logOut')}
        onConfirm={() => {
          setLogoutAll(false);
          // only leave once the server has ended every session — offline, nothing was logged out
          void auth.logoutEverywhere().then(
            () => {
              disconnectSocket();
              privacy.reset();
              goToLogin();
            },
            () => toast(t('privacy.logoutAllFailed')),
          );
        }}
        onCancel={() => setLogoutAll(false)}
      />
    </Screen>
  );
}
