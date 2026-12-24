import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { KeyRound, Lock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { ResendRow } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { t } from '@/i18n';
import { useCooldown } from '@/lib/useCooldown';
import { isOtpCode } from '@/lib/validation';
import { ApiError, auth } from '@/services/api';
import type { Reauth } from '@/services/api/auth';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

export interface ReauthValue { mode: 'password' | 'code'; password: string; code: string }
export const emptyReauth: ReauthValue = { mode: 'password', password: '', code: '' };

/** The proof to send, or null while it's incomplete. */
export const reauthProof = (v: ReauthValue): Reauth | null =>
  v.mode === 'password' ? (v.password ? { currentPassword: v.password } : null) : (isOtpCode(v.code) ? { code: v.code } : null);

/** What to tell the user when the server refused the proof (null: not a proof error). */
export function reauthError(e: unknown, v: ReauthValue): string | null {
  if (!(e instanceof ApiError)) return null;
  if (e.code === 'reauth_required') return v.mode === 'password' ? t('security.enterPassword') : t('security.enterCode');
  if (e.code === 'invalid_password') return t('security.wrongPassword');
  if (e.code === 'invalid_code' && v.mode === 'code') return t('auth.codeWrongOrExpired');
  return null;
}

/** "Confirm it's you" before a security change: the account password, or a code emailed to the account. */
export function ReauthFields({ value, onChange, editable = true }: { value: ReauthValue; onChange: (v: ReauthValue) => void; editable?: boolean }) {
  const { toast } = useApp();
  const cooldown = useCooldown('reauth');
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    let live = true;
    auth.methods().then((m) => {
      if (!live) return;
      setHasPassword(m.hasPassword);
      if (!m.hasPassword) onChange({ ...value, mode: 'code' });
    }, () => { if (live) setHasPassword(true); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const sendCode = async () => {
    if (sending || cooldown.left > 0) return;
    setSending(true);
    try {
      const r = await auth.requestReauthCode();
      cooldown.start(r.resendAfterSeconds || 60);
      setSent(true);
      toast(t('security.codeSent'));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('accountExtras.somethingWrong'));
    } finally {
      setSending(false);
    }
  };
  const switchTo = (mode: ReauthValue['mode']) => onChange({ mode, password: '', code: '' });

  return (
    <View style={{ gap: 10 }}>
      <AppText variant="label" color={colors.textSecondary}>{t('security.confirmItsYou')}</AppText>
      {value.mode === 'password' ? (
        <>
          <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>{t('security.passwordHint')}</AppText>
          <Field
            password icon={Lock} placeholder={t('security.password')} value={value.password} editable={editable}
            onChangeText={(v) => onChange({ ...value, password: v })} autoCapitalize="none" autoCorrect={false} autoComplete="current-password" textContentType="password"
          />
          <Button title={t('security.useCodeInstead')} variant="text" disabled={!editable} onPress={() => switchTo('code')} />
        </>
      ) : (
        <>
          <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>{t('security.codeHint')}</AppText>
          {sent ? (
            <>
              <Field
                icon={KeyRound} placeholder={t('security.code')} value={value.code} editable={editable}
                onChangeText={(v) => onChange({ ...value, code: v.replace(/\D/g, '').slice(0, 6) })}
                keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6}
              />
              <ResendRow secondsLeft={cooldown.left} busy={sending} onResend={() => void sendCode()} />
            </>
          ) : (
            <Button title={t('security.emailMeCode')} variant="secondary" disabled={!editable || sending || cooldown.left > 0} onPress={() => void sendCode()} />
          )}
          {hasPassword ? <Button title={t('security.usePasswordInstead')} variant="text" disabled={!editable} onPress={() => switchTo('password')} /> : null}
        </>
      )}
    </View>
  );
}
