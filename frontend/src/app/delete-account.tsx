import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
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
import { useCooldown } from '@/lib/useCooldown';
import { api, ApiError, beginAccountDeletion, isApiConfigured, type ApiUser } from '@/services/api';
import { connectSocket, disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

const legal = complianceApi(api);

const DELETED = ['privacy.deleted1', 'privacy.deleted2', 'privacy.deleted3', 'privacy.deleted4', 'privacy.deleted5'] as const;

/** Settings › Account › Delete my account (Google Play account-deletion policy, DPDP right to erasure). */
export default function DeleteAccount() {
  const { toast } = useApp();
  const [me, setMe] = useState<(ApiUser & { hasPassword?: boolean }) | null>(null);
  // until /users/me answers we don't know whether there is a password: an emailed code works for
  // every account (Google-only ones included), so it's the safe default if that request fails
  const [mode, setMode] = useState<'password' | 'code'>(isApiConfigured ? 'code' : 'password');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useFlightLock();
  const cooldown = useCooldown('delete-account');

  useEffect(() => {
    if (!isApiConfigured) return;
    void api.request<ApiUser & { hasPassword?: boolean }>('/users/me').then((u) => {
      setMe(u);
      setMode(u.hasPassword ? 'password' : 'code');
    }).catch(() => {});
  }, []);

  const proofReady = mode === 'password' ? password.length > 0 : /^\d{6}$/.test(code.trim());
  const canDelete = understood && proofReady && !busy;

  const sendCode = () => lock.run(async () => {
    if (cooldown.left > 0) return;
    setError(null);
    if (!isApiConfigured) { setCodeSent(true); return; }
    try {
      const r = await legal.requestDeletionCode();
      setCodeSent(true);
      cooldown.start(r.resendAfterSeconds);
      // sent:false — the server skipped it inside the resend cooldown; the last code still works
      toast(r.sent === false
        ? t('privacy.codeRecentlySent')
        : t('privacy.codeSentTo', { email: me?.email ?? t('privacy.yourEmail'), minutes: r.expiresInMinutes }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('privacy.codeSendFailed'));
    }
  });

  const doDelete = () => lock.run(async () => {
    setConfirm(false);
    if (!canDelete) return;
    if (!isApiConfigured) {
      toast(t('privacy.demoNothingToDelete'));
      return;
    }
    setBusy(true);
    setError(null);
    // The server's own force_logout (and 401s from other requests) would otherwise race the wipe
    // below and route to Log in halfway through: drop the socket first and hold those back.
    const endDeletion = beginAccountDeletion();
    disconnectSocket();
    let deleted = false;
    try {
      const myId = await api.currentUserId();
      await legal.deleteAccount(mode === 'password' ? { password } : { code: code.trim() });
      deleted = true;
      setPassword('');
      const { failed } = await wipeLocalData(myId);
      toast(failed.length ? t('privacy.deletedClearStorage') : t('privacy.deletedDone'));
      // ends the session locally → the root layout routes to Log in (with an "account deleted" note)
      await api.endSession('account_deleted');
    } catch (e) {
      if (deleted) {
        // the account is gone even if the local wipe threw: never leave the user signed in to it
        await api.endSession('account_deleted').catch(() => {});
        return;
      }
      endDeletion();
      connectSocket(); // still signed in: back online for messages
      if (e instanceof ApiError && e.isNetwork) setError(e.message);
      else if (e instanceof ApiError && e.status === 429) setError(t('privacy.tooManyAttempts'));
      else setError(e instanceof ApiError ? e.message : t('privacy.deleteFailed'));
    } finally {
      setBusy(false);
    }
  });

  return (
    <Screen>
      <Header title={t('privacy.deleteMyAccount')} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8 }} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', gap: 12, padding: 16, borderRadius: 16, backgroundColor: 'rgba(244,63,94,0.10)', borderWidth: 1, borderColor: 'rgba(244,63,94,0.35)' }}>
            <AlertTriangle size={22} color={colors.danger} />
            <AppText style={{ flex: 1, lineHeight: 21 }}>
              {t('privacy.deleteBanner').split('{bold}').map((part, i) => (i === 0 ? part : (
                <React.Fragment key={i}><AppText style={{ fontFamily: fonts.semibold }}>{t('privacy.deleteBannerBold')}</AppText>{part}</React.Fragment>
              )))}
            </AppText>
          </View>

          <AppText variant="bodyStrong" style={{ marginTop: 22, marginBottom: 10 }}>{t('privacy.willDelete')}</AppText>
          <View style={{ gap: 8 }}>
            {DELETED.map((k) => (
              <View key={k} style={{ flexDirection: 'row', gap: 10 }}>
                <Trash2 size={16} color={colors.textSecondary} style={{ marginTop: 2 }} />
                <AppText style={{ flex: 1 }} color={colors.textSecondary}>{t(k)}</AppText>
              </View>
            ))}
          </View>
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 12, lineHeight: 18 }}>
            {t('privacy.deleteSentNote')}
          </AppText>
          <Pressable onPress={() => nav.push({ pathname: '/legal', params: { doc: 'deletion' } })} accessibilityRole="link" hitSlop={6} style={{ marginTop: 8 }}>
            <AppText variant="label" color={colors.accentText} style={{ textDecorationLine: 'underline' }}>{t('privacy.whatsDeleted')}</AppText>
          </Pressable>

          <AppText variant="bodyStrong" style={{ marginTop: 26, marginBottom: 10 }}>{t('privacy.confirmYou')}</AppText>
          {mode === 'password' ? (
            <Field label={t('privacy.password')} icon={Lock} value={password} onChangeText={(v) => { setPassword(v); setError(null); }} password autoComplete="current-password" textContentType="password" autoCapitalize="none" autoCorrect={false} />
          ) : (
            <View style={{ gap: 12 }}>
              <Button
                title={codeSent ? (cooldown.left > 0 ? t('privacy.sendNewCodeIn', { seconds: cooldown.left }) : t('privacy.sendNewCode')) : me?.email ? t('privacy.emailCodeTo', { email: me.email }) : t('privacy.emailCode')}
                icon={Mail} variant="secondary" onPress={sendCode} disabled={busy || cooldown.left > 0}
              />
              {codeSent ? (
                <Field label={t('privacy.code6')} icon={KeyRound} value={code} onChangeText={(v) => { setCode(v.replace(/\D/g, '').slice(0, 6)); setError(null); }} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} />
              ) : null}
            </View>
          )}
          {me?.hasPassword !== false ? (
            <Pressable onPress={() => { setMode(mode === 'password' ? 'code' : 'password'); setError(null); }} hitSlop={6} accessibilityRole="button" style={{ marginTop: 10 }}>
              <AppText variant="label" color={colors.accentText}>{mode === 'password' ? t('privacy.useEmailCode') : t('privacy.usePassword')}</AppText>
            </Pressable>
          ) : null}

          <Pressable onPress={() => setUnderstood((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: understood }} style={{ flexDirection: 'row', gap: 12, marginTop: 24, alignItems: 'flex-start' }}>
            <Checkbox label={t('privacy.understand')} value={understood} onChange={setUnderstood} />
            <AppText style={{ flex: 1, fontSize: 14, lineHeight: 20 }} color={colors.textSecondary}>
              {t('privacy.understandText')}
            </AppText>
          </Pressable>
          <FormError text={error} />
          <Button title={busy ? t('privacy.deleting') : t('privacy.deleteMyAccount')} variant="danger" icon={Trash2} disabled={!canDelete} onPress={() => setConfirm(true)} style={{ marginTop: 24 }} />
          <BottomInset extra={24} />
        </ScrollView>
      </KeyboardAvoidingView>
      <ConfirmDialog
        visible={confirm}
        title={t('privacy.deleteTitle')}
        message={t('privacy.deleteMsg')}
        confirmLabel={t('privacy.deleteAccount')}
        onConfirm={doDelete}
        onCancel={() => setConfirm(false)}
      />
    </Screen>
  );
}
