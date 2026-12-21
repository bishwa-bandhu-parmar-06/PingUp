import React, { useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, StyleSheet, View } from 'react-native';
import { ArchiveRestore, ShieldAlert } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError } from '@/components/AuthBits';
import { Button, Field } from '@/components/Controls';
import { getBackupManager } from '@/lib/backup/device';
import { backupPrompts, type BackupPrompt } from '@/lib/backup/prompts';
import { log } from '@/lib/storage/expo';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

export const FOREIGN_BACKUP_NOTICE =
  'A backup from a previous PingUp account was found on this device. To protect privacy, it cannot be restored into a different account. Would you like to remove it now? Otherwise, it will be automatically deleted in 24 hours.';

const when = (at: number) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Root-level dialogs the backup layer needs after sign-in (restore with passphrase / another account's backup). */
export function BackupPrompts() {
  const prompt = useSyncExternalStore(backupPrompts.subscribe, backupPrompts.current);
  if (!prompt) return null;
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => onDismiss(prompt)}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.72)' }]} />
          <View accessibilityViewIsModal style={{ width: '100%', maxWidth: 380, backgroundColor: colors.raised, borderRadius: 22, borderWidth: 1, borderColor: colors.border, padding: 22 }}>
            {prompt.kind === 'foreign' ? <ForeignBackup prompt={prompt} /> : <RestoreBackup prompt={prompt} />}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Back button / outside: the safe choice — a foreign backup stays scheduled for deletion, a restore can be done later in Chat backup. */
function onDismiss(_p: BackupPrompt) {
  backupPrompts.done();
}

function ForeignBackup({ prompt }: { prompt: Extract<BackupPrompt, { kind: 'foreign' }> }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const deleteAt = Math.min(...prompt.backups.map((b) => b.deleteAt));
  const removeNow = async () => {
    setBusy(true);
    try {
      await getBackupManager()?.removeForeign(prompt.owner, prompt.backups.map((b) => b.file));
      toast('Previous account’s backup removed');
    } catch (e) {
      log.warn('backup_remove_foreign_failed', { err: e });
      toast('Couldn’t remove it now — it will be deleted automatically');
    } finally {
      setBusy(false);
      backupPrompts.done();
    }
  };
  const keep = () => {
    // already scheduled by the sign-in check: deleted at `deleteAt` (checked on every launch)
    toast(`It will be deleted automatically on ${when(deleteAt)}`);
    backupPrompts.done();
  };
  return (
    <>
      <ShieldAlert size={26} color={colors.accentText} />
      <AppText variant="title" style={{ fontSize: 17.5, marginTop: 12 }}>Backup from another account</AppText>
      <AppText color={colors.textSecondary} style={{ marginTop: 8, fontSize: 14.5, lineHeight: 21 }}>{FOREIGN_BACKUP_NOTICE}</AppText>
      <View style={{ gap: 10, marginTop: 20 }}>
        <Button title={busy ? 'Removing…' : 'Remove now'} variant="danger" onPress={() => void removeNow()} disabled={busy} />
        <Button title="Keep for now" variant="secondary" onPress={keep} disabled={busy} />
      </View>
    </>
  );
}

function RestoreBackup({ prompt }: { prompt: Extract<BackupPrompt, { kind: 'restore' }> }) {
  const { toast, reloadChats } = useApp();
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restore = async () => {
    const mgr = getBackupManager();
    if (!mgr || !pass) return;
    setBusy(true);
    setError(null);
    try {
      const n = await mgr.restore(prompt.owner, { passphrase: pass });
      setPass('');
      await reloadChats();
      toast(n ? `Restored ${n} messages` : 'Your chats are up to date');
      backupPrompts.done();
    } catch (e) {
      const code = (e as Error).message;
      setError(code === 'wrong_passphrase' ? 'That passphrase doesn’t match this backup' : code === 'foreign_backup' ? 'This backup belongs to a different account' : 'Couldn’t restore this backup');
      if (code !== 'wrong_passphrase') log.warn('backup_restore_failed', { errorCode: code });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ArchiveRestore size={26} color={colors.accentText} />
      <AppText variant="title" style={{ fontSize: 17.5, marginTop: 12 }}>Restore your chats</AppText>
      <AppText color={colors.textSecondary} style={{ marginTop: 8, fontSize: 14.5, lineHeight: 21 }}>
        An encrypted backup of this account from {when(prompt.backupAt)} is on this phone. Enter your backup passphrase to bring your chats back.
      </AppText>
      <View style={{ marginTop: 16 }}>
        <Field password placeholder="Backup passphrase" value={pass} onChangeText={(t) => { setPass(t); setError(null); }} autoFocus autoCapitalize="none" autoCorrect={false} editable={!busy} onSubmitEditing={() => void restore()} />
      </View>
      <FormError text={error} />
      <View style={{ gap: 10, marginTop: 16 }}>
        <Button title={busy ? 'Restoring…' : 'Restore'} onPress={() => void restore()} disabled={busy || !pass} />
        <Pressable onPress={() => backupPrompts.done()} disabled={busy} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 10 }}>
          <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>Not now</AppText>
        </Pressable>
        {busy ? <ActivityIndicator color={colors.accentText} /> : null}
      </View>
      <AppText variant="caption" color={colors.textTertiary} style={{ marginTop: 6, lineHeight: 17 }}>
        PingUp can’t reset or recover this passphrase. You can restore later from Settings › Chats › Chat backup.
      </AppText>
    </>
  );
}
