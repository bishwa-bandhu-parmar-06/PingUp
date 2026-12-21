import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { AlertTriangle, KeyRound, Lock, Mail, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError } from '@/components/AuthBits';
import { Button, Checkbox, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { wipeLocalData } from '@/lib/accountWipe';
import { useFlightLock } from '@/lib/flightLock';
import { complianceApi } from '@/lib/legal';
import { nav } from '@/lib/nav';
import { api, ApiError, isApiConfigured, type ApiUser } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const legal = complianceApi(api);

const DELETED = [
  'Your profile, username, email, mobile number and photo',
  'Your password, Google link and every signed-in device',
  'Your encryption keys and messages still waiting to be delivered',
  'Your status updates, call history, blocked list and settings',
  'All chats, media, recordings and logs on this phone',
];

/**
 * Settings › Account › Delete my account (Google Play account-deletion policy, DPDP right to erasure).
 * Re-authenticate (password, or a code emailed to the account), confirm, then the server deletes the
 * account and this phone wipes its local data and returns to Log in.
 */
export default function DeleteAccount() {
  const { toast } = useApp();
  const [me, setMe] = useState<(ApiUser & { hasPassword?: boolean }) | null>(null);
  const [mode, setMode] = useState<'password' | 'code'>('password');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useFlightLock();

  useEffect(() => {
    if (!isApiConfigured) return;
    void api.request<ApiUser & { hasPassword?: boolean }>('/users/me').then((u) => {
      setMe(u);
      if (!u.hasPassword) setMode('code');
    }).catch(() => {});
  }, []);

  const proofReady = mode === 'password' ? password.length > 0 : /^\d{6}$/.test(code.trim());
  const canDelete = understood && proofReady && !busy;

  const sendCode = () => lock.run(async () => {
    setError(null);
    if (!isApiConfigured) { setCodeSent(true); return; }
    try {
      const r = await legal.requestDeletionCode();
      setCodeSent(true);
      toast(`Code sent to ${me?.email ?? 'your email'} · valid ${r.expiresInMinutes} min`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Couldn’t send the code — try again.');
    }
  });

  const doDelete = () => lock.run(async () => {
    setConfirm(false);
    if (!canDelete) return;
    if (!isApiConfigured) {
      toast('Demo mode: nothing to delete on a server');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const myId = await api.currentUserId();
      await legal.deleteAccount(mode === 'password' ? { password } : { code: code.trim() });
      setPassword('');
      disconnectSocket();
      const { failed } = await wipeLocalData(myId);
      toast(failed.length ? 'Account deleted. Clear PingUp’s storage in Android settings to finish removing local files.' : 'Your PingUp account has been deleted');
      // ends the session locally → the root layout routes to Log in
      await api.endSession('account_deleted');
      router.replace('/login');
    } catch (e) {
      if (e instanceof ApiError && e.isNetwork) setError(e.message);
      else if (e instanceof ApiError && e.status === 429) setError('Too many attempts — wait a few minutes and try again.');
      else setError(e instanceof ApiError ? e.message : 'Couldn’t delete your account — try again.');
    } finally {
      setBusy(false);
    }
  });

  return (
    <Screen>
      <Header title="Delete my account" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8 }} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', gap: 12, padding: 16, borderRadius: 16, backgroundColor: 'rgba(244,63,94,0.10)', borderWidth: 1, borderColor: 'rgba(244,63,94,0.35)' }}>
            <AlertTriangle size={22} color={colors.danger} />
            <AppText style={{ flex: 1, lineHeight: 21 }}>
              Deleting your account is <AppText style={{ fontFamily: fonts.semibold }}>immediate and permanent</AppText>. It can’t be undone, and your chat history can’t be recovered.
            </AppText>
          </View>

          <AppText variant="bodyStrong" style={{ marginTop: 22, marginBottom: 10 }}>This will delete</AppText>
          <View style={{ gap: 8 }}>
            {DELETED.map((t) => (
              <View key={t} style={{ flexDirection: 'row', gap: 10 }}>
                <Trash2 size={16} color={colors.textSecondary} style={{ marginTop: 2 }} />
                <AppText style={{ flex: 1 }} color={colors.textSecondary}>{t}</AppText>
              </View>
            ))}
          </View>
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 12, lineHeight: 18 }}>
            Messages you already sent stay on your contacts’ phones — they’re end-to-end encrypted, so we never had a copy to delete. If you were a group’s only admin, another member becomes admin.
          </AppText>
          <Pressable onPress={() => nav.push({ pathname: '/legal', params: { doc: 'deletion' } })} accessibilityRole="link" hitSlop={6} style={{ marginTop: 8 }}>
            <AppText variant="label" color={colors.accentText} style={{ textDecorationLine: 'underline' }}>What’s deleted and what isn’t</AppText>
          </Pressable>

          <AppText variant="bodyStrong" style={{ marginTop: 26, marginBottom: 10 }}>Confirm it’s you</AppText>
          {mode === 'password' ? (
            <Field label="Password" icon={Lock} value={password} onChangeText={(t) => { setPassword(t); setError(null); }} password autoComplete="current-password" textContentType="password" autoCapitalize="none" autoCorrect={false} />
          ) : (
            <View style={{ gap: 12 }}>
              <Button title={codeSent ? 'Send a new code' : `Email a code${me?.email ? ` to ${me.email}` : ''}`} icon={Mail} variant="secondary" onPress={sendCode} disabled={busy} />
              {codeSent ? (
                <Field label="6-digit code" icon={KeyRound} value={code} onChangeText={(t) => { setCode(t.replace(/\D/g, '').slice(0, 6)); setError(null); }} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} />
              ) : null}
            </View>
          )}
          {me?.hasPassword !== false ? (
            <Pressable onPress={() => { setMode(mode === 'password' ? 'code' : 'password'); setError(null); }} hitSlop={6} accessibilityRole="button" style={{ marginTop: 10 }}>
              <AppText variant="label" color={colors.accentText}>{mode === 'password' ? 'Use a code from your email instead' : 'Use my password instead'}</AppText>
            </Pressable>
          ) : null}

          <Pressable onPress={() => setUnderstood((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: understood }} style={{ flexDirection: 'row', gap: 12, marginTop: 24, alignItems: 'flex-start' }}>
            <Checkbox value={understood} onChange={setUnderstood} />
            <AppText style={{ flex: 1, fontSize: 14, lineHeight: 20 }} color={colors.textSecondary}>
              I understand my account and the data listed above will be permanently deleted.
            </AppText>
          </Pressable>
          <FormError text={error} />
          <Button title={busy ? 'Deleting…' : 'Delete my account'} variant="danger" icon={Trash2} disabled={!canDelete} onPress={() => setConfirm(true)} style={{ marginTop: 24 }} />
          <BottomInset extra={24} />
        </ScrollView>
      </KeyboardAvoidingView>
      <ConfirmDialog
        visible={confirm}
        title="Delete your account?"
        message="This permanently deletes your PingUp account and erases PingUp’s data from this phone."
        confirmLabel="Delete account"
        onConfirm={doDelete}
        onCancel={() => setConfirm(false)}
      />
    </Screen>
  );
}
