import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { router } from 'expo-router';
import { AtSign, ChevronRight, KeyRound, LogOut, Mail, Phone, Trash2 } from 'lucide-react-native';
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
import { colors } from '@/theme';

/** Settings › Account — email, username, phone number (each opens its edit page) and Log out, then sign-in methods,
 *  sign out everywhere and delete account. */
export default function Account() {
  const { toast } = useApp();
  const [logoutAll, setLogoutAll] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const chevron = <ChevronRight size={18} color={colors.textSecondary} />;
  // the same cache the Profile pages use, so an edit shows here at once when you come back
  const acc = useMyAccount();
  const loading = isApiConfigured ? 'Loading…' : 'Demo mode';
  const edit = (field: 'email' | 'username' | 'mobile') => () => nav.push({ pathname: '/edit-field', params: { field } });

  return (
    <Screen>
      <Header title="Account" />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row
            icon={Mail}
            title="Email address"
            subtitle={acc ? (acc.email ? `${acc.email}${acc.emailVerified ? '' : ' · not verified'}` : 'Add an email address') : loading}
            right={chevron}
            onPress={edit('email')}
          />
          <Row icon={AtSign} title="Username" subtitle={acc ? (acc.username ? `@${acc.username}` : 'Add a username') : loading} right={chevron} onPress={edit('username')} />
          <Row icon={Phone} title="Change phone number" subtitle={acc ? (acc.mobile ? prettyE164(acc.mobile) : 'Add your phone number') : loading} right={chevron} onPress={edit('mobile')} />
          <Row icon={LogOut} title="Log out" danger onPress={() => setLogoutOpen(true)} />
        </Card>
        <Card style={{ marginTop: 16 }}>
          <Row icon={KeyRound} title="Sign-in methods" subtitle="Password, Google, this device" right={chevron} onPress={() => nav.push('/sign-in-methods')} />
        </Card>
        <Card style={{ marginTop: 16 }}>
          {isApiConfigured ? <Row icon={LogOut} title="Log out of all devices" subtitle="Ends every session, including this one" onPress={() => setLogoutAll(true)} /> : null}
          <Row icon={Trash2} title="Delete my account" subtitle="Permanently delete your account and data" danger onPress={() => nav.push('/delete-account')} />
        </Card>
        <BottomInset />
      </ScrollView>
      <LogoutDialog visible={logoutOpen} onClose={() => setLogoutOpen(false)} />
      <ConfirmDialog
        visible={logoutAll}
        title="Log out of all devices?"
        message="You’ll need to log in again on every device, including this one."
        confirmLabel="Log out"
        onConfirm={() => {
          setLogoutAll(false);
          // only leave once the server has ended every session — offline, nothing was logged out
          void auth.logoutEverywhere().then(
            () => {
              disconnectSocket();
              privacy.reset();
              router.replace('/login');
            },
            () => toast('Couldn’t reach PingUp — nothing was logged out. Try again.'),
          );
        }}
        onCancel={() => setLogoutAll(false)}
      />
    </Screen>
  );
}
