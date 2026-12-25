import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { EyeOff, KeyRound, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Field, Row, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import { chatLock, useChatLock, useLockHold } from '@/lib/chatLock';
import { secretProblem } from '@/lib/chatLockCore';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

/** Locked chats › ⋮ › Chat lock settings: the optional secret code. The code is kept only as a salted hash in this
 *  phone's keystore — never in a backup. */
export default function ChatLockSettings() {
  const { toast } = useApp();
  const { hasSecret, hideRow, locked, unlocked } = useChatLock();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // locked again while this is open: ask first, or anyone could set a new code
  useLockHold(unlocked, () => {});
  useEffect(() => {
    if (!unlocked) nav.replace({ pathname: '/chat-unlock', params: { then: 'settings' } });
  }, [unlocked]);

  const save = async () => {
    const problem = secretProblem(code, confirm);
    if (problem) return setError(problem);
    setBusy(true);
    try {
      await chatLock.setSecret(code);
      setEditing(false); setCode(''); setConfirm('');
      toast(hasSecret ? t('privacy.secretChanged') : t('privacy.secretSet'));
    } catch {
      setError(t('privacy.secretSaveFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (!unlocked) return <Screen>{null}</Screen>;
  return (
    <Screen>
      <Header title={t('privacy.chatLockSettings')} />
      <ScrollView contentContainerStyle={{ paddingVertical: 8 }}>
        <Row icon={KeyRound} title={hasSecret ? t('privacy.changeSecret') : t('privacy.secretCode')}
          subtitle={hasSecret ? t('privacy.secretSubHas') : t('privacy.secretSubNone')}
          onPress={() => { setEditing(true); setError(''); }} />
        <Row icon={EyeOff} title={t('privacy.hideLocked')} wrap
          subtitle={hasSecret ? t('privacy.hideLockedSub') : t('privacy.setSecretFirst')}
          right={<Toggle value={hideRow} onChange={(v) => { if (!hasSecret) return toast(t('privacy.setSecretFirst')); void chatLock.setHideRow(v); }} label={t('privacy.hideLocked')} />}
          onPress={() => { if (!hasSecret) return setEditing(true); void chatLock.setHideRow(!hideRow); }} />
        {hasSecret ? <Row icon={Trash2} title={t('privacy.removeSecret')} danger onPress={() => setRemoving(true)} /> : null}
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 16, lineHeight: 18 }}>
          {t(hasSecret ? 'privacy.lockNoteSecret' : 'privacy.lockNote', { count: locked.size })}
        </AppText>
      </ScrollView>
      <BottomInset />

      <BottomSheet visible={editing} onClose={() => { setEditing(false); setCode(''); setConfirm(''); }} title={hasSecret ? t('privacy.changeSecret') : t('privacy.createSecret')}>
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 10 }}>
          <AppText color={colors.textSecondary} style={{ lineHeight: 20 }}>{t('privacy.secretHint')}</AppText>
          <Field password icon={KeyRound} placeholder={t('privacy.secretCode')} value={code} onChangeText={(v) => { setCode(v); setError(''); }} autoCapitalize="none" autoCorrect={false} autoFocus editable={!busy} />
          <Field password icon={KeyRound} placeholder={t('privacy.confirmSecret')} value={confirm} onChangeText={(v) => { setConfirm(v); setError(''); }} autoCapitalize="none" autoCorrect={false} editable={!busy} onSubmitEditing={() => void save()} />
          {error ? <AppText color={colors.danger} style={{ fontSize: 13.5 }}>{error}</AppText> : null}
          <Button title={t('common.save')} disabled={busy || !code.trim()} onPress={() => void save()} />
        </View>
      </BottomSheet>

      <ConfirmDialog
        visible={removing}
        title={t('privacy.removeSecretQ')}
        message={t('privacy.removeSecretMsg')}
        confirmLabel={t('common.remove')}
        onCancel={() => setRemoving(false)}
        onConfirm={() => { setRemoving(false); void chatLock.removeSecret().then(() => toast(t('privacy.secretRemoved'))); }}
      />
    </Screen>
  );
}
