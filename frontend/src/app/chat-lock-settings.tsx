import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { EyeOff, KeyRound, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Field, Row, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import { chatLock, useChatLock } from '@/lib/chatLock';
import { secretProblem } from '@/lib/chatLockCore';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/**
 * Locked chats › ⋮ › Chat lock settings: the optional secret code. With a code set, the Locked chats
 * row can be hidden from Chats; typing the exact code in the Chats search opens Locked chats.
 * The code is kept only as a salted hash in this phone's keystore — never in a backup.
 */
export default function ChatLockSettings() {
  const { toast } = useApp();
  const { hasSecret, hideRow, locked } = useChatLock();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const problem = secretProblem(code, confirm);
    if (problem) return setError(problem);
    setBusy(true);
    try {
      await chatLock.setSecret(code);
      setEditing(false); setCode(''); setConfirm('');
      toast(hasSecret ? 'Secret code changed' : 'Secret code set');
    } catch {
      setError('Couldn’t save the code — try again');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title="Chat lock settings" />
      <ScrollView contentContainerStyle={{ paddingVertical: 8 }}>
        <Row icon={KeyRound} title={hasSecret ? 'Change secret code' : 'Secret code'}
          subtitle={hasSecret ? 'Type it in the Chats search to open Locked chats' : 'Optional · open locked chats by typing a code in search'}
          onPress={() => { setEditing(true); setError(''); }} />
        <Row icon={EyeOff} title="Hide locked chats" wrap
          subtitle={hasSecret ? 'Hide the Locked chats row from Chats. Open them by typing your secret code in the search bar.' : 'Set a secret code first'}
          right={<Toggle value={hideRow} onChange={(v) => { if (!hasSecret) return toast('Set a secret code first'); void chatLock.setHideRow(v); }} label="Hide locked chats" />}
          onPress={() => { if (!hasSecret) return setEditing(true); void chatLock.setHideRow(!hideRow); }} />
        {hasSecret ? <Row icon={Trash2} title="Remove secret code" danger onPress={() => setRemoving(true)} /> : null}
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 16, lineHeight: 18 }}>
          {locked.size} locked chat{locked.size === 1 ? '' : 's'} on this phone. Locked chats open with your fingerprint, face or screen lock{hasSecret ? ', or your secret code' : ''}. The secret code is stored only on this phone, as a protected hash, and isn’t included in chat backups.
        </AppText>
      </ScrollView>
      <BottomInset />

      <BottomSheet visible={editing} onClose={() => { setEditing(false); setCode(''); setConfirm(''); }} title={hasSecret ? 'Change secret code' : 'Create a secret code'}>
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 10 }}>
          <AppText color={colors.textSecondary} style={{ lineHeight: 20 }}>Use a word, phrase or emoji you’ll remember — at least 4 characters. It can’t be recovered if you forget it.</AppText>
          <Field password icon={KeyRound} placeholder="Secret code" value={code} onChangeText={(t) => { setCode(t); setError(''); }} autoCapitalize="none" autoCorrect={false} autoFocus editable={!busy} />
          <Field password icon={KeyRound} placeholder="Confirm secret code" value={confirm} onChangeText={(t) => { setConfirm(t); setError(''); }} autoCapitalize="none" autoCorrect={false} editable={!busy} onSubmitEditing={() => void save()} />
          {error ? <AppText color={colors.danger} style={{ fontSize: 13.5 }}>{error}</AppText> : null}
          <Button title="Save" disabled={busy || !code.trim()} onPress={() => void save()} />
        </View>
      </BottomSheet>

      <ConfirmDialog
        visible={removing}
        title="Remove secret code?"
        message="Locked chats will open only with your fingerprint, face or screen lock, and the Locked chats row will show in Chats again."
        confirmLabel="Remove"
        onCancel={() => setRemoving(false)}
        onConfirm={() => { setRemoving(false); void chatLock.removeSecret().then(() => toast('Secret code removed')); }}
      />
    </Screen>
  );
}
