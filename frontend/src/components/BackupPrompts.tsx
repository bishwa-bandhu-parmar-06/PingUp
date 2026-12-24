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
import { fmtDate, t } from '@/i18n';
import { colors, fonts } from '@/theme';

const when = (at: number) => fmtDate(at, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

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
      toast(t('onboarding.backupRemoved'));
    } catch (e) {
      log.warn('backup_remove_foreign_failed', { err: e });
      toast(t('onboarding.removeFailed'));
    } finally {
      setBusy(false);
      backupPrompts.done();
    }
  };
  const keep = () => {
    // already scheduled by the sign-in check: deleted at `deleteAt` (checked on every launch)
    toast(t('onboarding.deletedOn', { date: when(deleteAt) }));
    backupPrompts.done();
  };
  return (
    <>
      <ShieldAlert size={26} color={colors.accentText} />
      <AppText variant="title" style={{ fontSize: 17.5, marginTop: 12 }}>{t('onboarding.backupFromAnother')}</AppText>
      <AppText color={colors.textSecondary} style={{ marginTop: 8, fontSize: 14.5, lineHeight: 21 }}>{t('onboarding.foreignBackupNotice')}</AppText>
      <View style={{ gap: 10, marginTop: 20 }}>
        <Button title={busy ? t('onboarding.removing') : t('onboarding.removeNow')} variant="danger" onPress={() => void removeNow()} disabled={busy} />
        <Button title={t('onboarding.keepForNow')} variant="secondary" onPress={keep} disabled={busy} />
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
      toast(n ? t('onboarding.restoredMessages', { count: n }) : t('onboarding.chatsUpToDate'));
      backupPrompts.done();
    } catch (e) {
      const code = (e as Error).message;
      setError(code === 'wrong_passphrase' ? t('onboarding.wrongPassphrase') : code === 'foreign_backup' ? t('onboarding.foreignBackup') : t('onboarding.restoreFailed'));
      if (code !== 'wrong_passphrase') log.warn('backup_restore_failed', { errorCode: code });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ArchiveRestore size={26} color={colors.accentText} />
      <AppText variant="title" style={{ fontSize: 17.5, marginTop: 12 }}>{t('onboarding.restoreTitle')}</AppText>
      <AppText color={colors.textSecondary} style={{ marginTop: 8, fontSize: 14.5, lineHeight: 21 }}>
        {t('onboarding.restoreBody', { date: when(prompt.backupAt) })}
      </AppText>
      <View style={{ marginTop: 16 }}>
        <Field password placeholder={t('onboarding.backupPassphrase')} value={pass} onChangeText={(v) => { setPass(v); setError(null); }} autoFocus autoCapitalize="none" autoCorrect={false} editable={!busy} onSubmitEditing={() => void restore()} />
      </View>
      <FormError text={error} />
      <View style={{ gap: 10, marginTop: 16 }}>
        <Button title={busy ? t('onboarding.restoring') : t('onboarding.restore')} onPress={() => void restore()} disabled={busy || !pass} />
        <Pressable onPress={() => backupPrompts.done()} disabled={busy} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 10 }}>
          <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('common.notNow')}</AppText>
        </Pressable>
        {busy ? <ActivityIndicator color={colors.accentText} /> : null}
      </View>
      <AppText variant="caption" color={colors.textTertiary} style={{ marginTop: 6, lineHeight: 17 }}>
        {t('onboarding.passphraseNote')}
      </AppText>
    </>
  );
}
