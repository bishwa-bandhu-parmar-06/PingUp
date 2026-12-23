import React, { useCallback, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ArchiveRestore, CalendarClock, ChevronRight, CloudUpload, FileDown, FileUp, KeyRound, Lock, PowerOff } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError } from '@/components/AuthBits';
import { Button, Card, Field, Row, SectionLabel, ValueText } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog, OptionSheet } from '@/components/Sheets';
import { exportBackup, getBackupManager, pickBackupFile } from '@/lib/backup/device';
import { MIN_PASSPHRASE, passphraseProblem } from '@/lib/backup/format';
import type { BackupFrequency, BackupStatus } from '@/lib/backup/manager';
import { formatBytes } from '@/lib/storage/paths';
import { log } from '@/lib/storage/expo';
import { api, isApiConfigured } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const FREQ: { value: BackupFrequency; label: string; sub?: string }[] = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'off', label: 'Only when I tap “Back up now”' },
];
const when = (at: number | null) => (at ? new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'Never');
const restoreError = (code: string) =>
  code === 'wrong_passphrase' ? 'That passphrase doesn’t match this backup'
    : code === 'foreign_backup' ? 'This backup belongs to a different PingUp account, so it can’t be restored here'
      : code === 'not_a_backup' ? 'That file isn’t a PingUp backup'
        : code === 'backup_too_new' ? 'Update PingUp to restore this backup'
          : 'Couldn’t restore this backup';

/** Settings › Chats › Chat backup — encrypted (zero-knowledge) backup of this phone's chat history. */
export default function ChatBackup() {
  const { toast, reloadChats } = useApp();
  const mgr = getBackupManager();
  const [owner, setOwner] = useState<string | null>(null);
  const [st, setSt] = useState<BackupStatus | null>(null);
  /** a backup of this account already on the phone (e.g. after a reinstall), not yet unlocked */
  const [foundAt, setFoundAt] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pass, setPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** the "Turn on" form's own error (the restore card above may be showing at the same time) */
  const [enableError, setEnableError] = useState<string | null>(null);
  /** asking for the passphrase to restore: this phone's backup (own) or a picked file (bytes) */
  const [unlock, setUnlock] = useState<{ bytes?: Uint8Array } | null>(null);
  const [freqOpen, setFreqOpen] = useState(false);
  const [offOpen, setOffOpen] = useState(false);

  const refresh = useCallback(async () => {
    if (!mgr || !isApiConfigured) return;
    const id = await api.currentUserId();
    if (!id) return;
    setOwner(id);
    const s = await mgr.status(id);
    setSt(s);
    setFoundAt(!s.enabled && s.hasFile ? await mgr.ownBackupAt(id) : null);
  }, [mgr]);
  useFocusEffect(useCallback(() => { void refresh().catch(() => {}); }, [refresh]));

  const run = async (label: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(label);
    setError(null);
    setEnableError(null);
    try {
      await fn();
    } finally {
      setBusy(null);
      void refresh().catch(() => {});
    }
  };

  const turnOn = () => run('Encrypting your backup…', async () => {
    const problem = passphraseProblem(newPass, confirm);
    if (problem) { setEnableError(problem); return; }
    try {
      const r = await mgr!.enable(owner!, newPass);
      setNewPass('');
      setConfirm('');
      toast(`Backed up ${r.messages} messages`);
    } catch (e) {
      log.warn('backup_enable_failed', { err: e });
      setEnableError('Couldn’t create the backup — check free space and try again');
    }
  });

  const backupNow = () => run('Backing up…', async () => {
    try {
      const r = await mgr!.backupNow(owner!);
      toast(`Backed up ${r.messages} messages`);
    } catch (e) {
      log.warn('backup_now_failed', { err: e });
      toast('Couldn’t back up — check free space and try again');
    }
  });

  const restore = (opts: { passphrase?: string; bytes?: Uint8Array }) => run('Restoring…', async () => {
    try {
      const n = await mgr!.restore(owner!, opts);
      setPass('');
      setUnlock(null);
      await reloadChats();
      toast(n ? `Restored ${n} messages` : 'Your chats are already up to date');
    } catch (e) {
      const code = (e as Error).message;
      if (opts.passphrase === undefined && (code === 'needs_passphrase' || code === 'wrong_passphrase')) {
        setUnlock({ bytes: opts.bytes }); // the key on this phone doesn't open it: ask for its passphrase
        return;
      }
      setError(restoreError(code));
      if (code !== 'wrong_passphrase') toast(restoreError(code));
    }
  });

  const restoreFromFile = async () => {
    const bytes = await pickBackupFile().catch(() => null);
    if (!bytes || !mgr || !owner) return;
    try {
      // never ask a passphrase for (or open) another account's backup
      if (!mgr.inspect(bytes, owner).mine) { toast(restoreError('foreign_backup')); return; }
    } catch (e) {
      toast(restoreError((e as Error).message));
      return;
    }
    restore({ bytes });
  };

  const exportFile = () => run('Preparing…', async () => {
    if (!(await exportBackup(owner!).catch(() => false))) toast('Back up first, then export');
  });

  if (!mgr || !isApiConfigured) {
    return (
      <Screen>
        <Header title="Chat backup" />
        <AppText color={colors.textSecondary} style={{ padding: 24 }}>Chat backup needs the PingUp app on Android.</AppText>
      </Screen>
    );
  }

  const unlockCard = unlock || (foundAt && !st?.enabled) ? (
    <>
      <SectionLabel>Restore</SectionLabel>
      <Card style={{ padding: 16 }}>
        <AppText style={{ lineHeight: 21 }}>
          {unlock?.bytes ? 'Enter the passphrase you used for this backup file.' : `A backup of this account from ${when(foundAt)} is on this phone. Enter its passphrase to restore your chats.`}
        </AppText>
        <View style={{ marginTop: 14 }}>
          <Field password placeholder="Backup passphrase" value={pass} onChangeText={(t) => { setPass(t); setError(null); }} autoCapitalize="none" autoCorrect={false} editable={!busy} />
        </View>
        <FormError text={error} />
        <Button title="Restore" icon={ArchiveRestore} style={{ marginTop: 14 }} disabled={!!busy || !pass} onPress={() => restore({ passphrase: pass, bytes: unlock?.bytes })} />
        {unlock ? <Button title="Cancel" variant="text" onPress={() => { setUnlock(null); setPass(''); }} /> : null}
      </Card>
    </>
  ) : null;

  return (
    <Screen>
      <Header title="Chat backup" subtitle="End-to-end encrypted" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 16, marginTop: 8, padding: 16, borderRadius: 16, backgroundColor: colors.accentTint }}>
            <Lock size={20} color={colors.accentText} />
            <AppText variant="caption" style={{ flex: 1, lineHeight: 19 }}>
              Your messages are encrypted on this phone with a passphrase only you know before the backup is saved. PingUp can’t read it or recover the passphrase.
              Android’s backup to your Google account keeps a copy, so after a reinstall you can sign in and restore. Photos and files aren’t included.
            </AppText>
          </View>

          {busy ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 16, marginHorizontal: 16 }}>
              <ActivityIndicator color={colors.accentText} />
              <AppText color={colors.textSecondary}>{busy}</AppText>
            </View>
          ) : null}

          {unlockCard}

          {st?.enabled ? (
            <>
              <SectionLabel>Last backup</SectionLabel>
              <Card>
                <Row icon={CloudUpload} title={when(st.lastBackupAt)} subtitle={st.size ? `${formatBytes(st.size)} · encrypted` : 'Encrypted'} />
                <View style={{ padding: 16, paddingTop: 4 }}>
                  <Button title="Back up now" onPress={() => void backupNow()} disabled={!!busy} />
                </View>
              </Card>
              <SectionLabel>Settings</SectionLabel>
              <Card>
                <Row icon={CalendarClock} title="Automatic backup" right={<View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><ValueText>{st.frequency === 'off' ? 'Manual' : FREQ.find((f) => f.value === st.frequency)?.label ?? 'Daily'}</ValueText><ChevronRight size={16} color={colors.textSecondary} /></View>} onPress={() => setFreqOpen(true)} />
                <Row icon={FileDown} title="Export backup file" subtitle="Save the encrypted file to Drive, Files or a computer" onPress={() => void exportFile()} />
                <Row icon={FileUp} title="Restore from file" subtitle="Bring back chats from a .pubak backup of this account" onPress={() => void restoreFromFile()} />
                <Row icon={PowerOff} title="Turn off chat backup" subtitle="Deletes the backup on this phone" danger onPress={() => setOffOpen(true)} />
              </Card>
            </>
          ) : st ? (
            <>
              <SectionLabel>Turn on chat backup</SectionLabel>
              <Card style={{ padding: 16, gap: 12 }}>
                <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 19 }}>
                  Choose a passphrase of at least {MIN_PASSPHRASE} characters. You’ll need it to restore on a new or reset phone.
                  {foundAt ? ' Turning backup on with a new passphrase replaces the backup above — restore it first if you still know its passphrase.' : ''}
                </AppText>
                <Field password icon={KeyRound} placeholder="Passphrase" value={newPass} onChangeText={(t) => { setNewPass(t); setEnableError(null); }} autoCapitalize="none" autoCorrect={false} editable={!busy && !unlock} />
                <Field password icon={KeyRound} placeholder="Confirm passphrase" value={confirm} onChangeText={(t) => { setConfirm(t); setEnableError(null); }} autoCapitalize="none" autoCorrect={false} editable={!busy && !unlock} />
                <FormError text={enableError ?? (!unlockCard ? error : null)} />
                {/* a forgotten passphrase must not lock backup off forever: a new one replaces the old backup */}
                <Button title={foundAt ? 'Replace old backup & turn on' : 'Turn on & back up'} onPress={() => void turnOn()} disabled={!!busy || !!unlock || !newPass || !confirm} />
              </Card>
              <Card style={{ marginTop: 16 }}>
                <Row icon={FileUp} title="Restore from file" subtitle="Bring back chats from a .pubak backup of this account" onPress={() => void restoreFromFile()} />
              </Card>
            </>
          ) : (
            <ActivityIndicator style={{ marginTop: 24 }} color={colors.accentText} />
          )}
          <BottomInset extra={24} />
        </ScrollView>
      </KeyboardAvoidingView>

      <OptionSheet
        visible={freqOpen}
        title="Automatic backup"
        options={FREQ}
        value={st?.frequency ?? 'daily'}
        onSelect={(v) => { setFreqOpen(false); if (owner) void mgr.setFrequency(owner, v).then(refresh); }}
        onClose={() => setFreqOpen(false)}
      />
      <ConfirmDialog
        visible={offOpen}
        title="Turn off chat backup?"
        message="The encrypted backup on this phone is deleted. Your chats on this phone stay. Copies you exported aren’t affected."
        confirmLabel="Turn off"
        onConfirm={() => { setOffOpen(false); void run('Turning off…', async () => { await mgr.disable(owner!); toast('Chat backup is off'); }); }}
        onCancel={() => setOffOpen(false)}
      />
    </Screen>
  );
}
