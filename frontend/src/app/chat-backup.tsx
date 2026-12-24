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
import { DriveBackupCard } from '@/components/DriveBackupCard';
import { exportBackup, getBackupManager, pickBackupFile } from '@/lib/backup/device';
import { MIN_PASSPHRASE, passphraseProblem } from '@/lib/backup/format';
import type { BackupFrequency, BackupStatus } from '@/lib/backup/manager';
import { fmtDate, t } from '@/i18n';
import { formatBytes } from '@/lib/storage/paths';
import { log } from '@/lib/storage/expo';
import { api, isApiConfigured } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const freqOptions = (): { value: BackupFrequency; label: string; sub?: string }[] => [
  { value: 'daily', label: t('storage.freqDaily') },
  { value: 'weekly', label: t('storage.freqWeekly') },
  { value: 'monthly', label: t('storage.freqMonthly') },
  { value: 'off', label: t('storage.freqOff') },
];
const when = (at: number | null) => (at ? fmtDate(at, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : t('common.never'));
const restoreError = (code: string) =>
  code === 'wrong_passphrase' ? t('storage.errWrongPass')
    : code === 'foreign_backup' ? t('storage.errForeign')
      : code === 'not_a_backup' ? t('storage.errNotBackup')
        : code === 'backup_too_new' ? t('storage.errTooNew')
          : t('storage.errRestore');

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

  const turnOn = () => run(t('storage.busyEncrypting'), async () => {
    const problem = passphraseProblem(newPass, confirm);
    if (problem) { setEnableError(problem); return; }
    try {
      const r = await mgr!.enable(owner!, newPass);
      setNewPass('');
      setConfirm('');
      toast(t('storage.backedUp', { count: r.messages }));
    } catch (e) {
      log.warn('backup_enable_failed', { err: e });
      setEnableError(t('storage.enableFailed'));
    }
  });

  const backupNow = () => run(t('storage.busyBackingUp'), async () => {
    try {
      const r = await mgr!.backupNow(owner!);
      toast(t('storage.backedUp', { count: r.messages }));
    } catch (e) {
      log.warn('backup_now_failed', { err: e });
      toast(t('storage.backupFailed'));
    }
  });

  const restore = (opts: { passphrase?: string; bytes?: Uint8Array }) => run(t('storage.busyRestoring'), async () => {
    try {
      const n = await mgr!.restore(owner!, opts);
      setPass('');
      setUnlock(null);
      await reloadChats();
      toast(n ? t('storage.restored', { count: n }) : t('storage.upToDate'));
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

  const restoreFromFile = async () => restoreBytes(await pickBackupFile().catch(() => null));
  const restoreBytes = (bytes: Uint8Array | null) => {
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

  const exportFile = () => run(t('storage.busyPreparing'), async () => {
    if (!(await exportBackup(owner!).catch(() => false))) toast(t('storage.exportFirst'));
  });

  if (!mgr || !isApiConfigured) {
    return (
      <Screen>
        <Header title={t('storage.chatBackup')} />
        <AppText color={colors.textSecondary} style={{ padding: 24 }}>{t('storage.needsAndroid')}</AppText>
      </Screen>
    );
  }

  const unlockCard = unlock || (foundAt && !st?.enabled) ? (
    <>
      <SectionLabel>{t('storage.restore')}</SectionLabel>
      <Card style={{ padding: 16 }}>
        <AppText style={{ lineHeight: 21 }}>
          {unlock?.bytes ? t('storage.enterFilePass') : t('storage.foundBackup', { date: when(foundAt) })}
        </AppText>
        <View style={{ marginTop: 14 }}>
          <Field password placeholder={t('storage.passPlaceholder')} value={pass} onChangeText={(v) => { setPass(v); setError(null); }} autoCapitalize="none" autoCorrect={false} editable={!busy} />
        </View>
        <FormError text={error} />
        <Button title={t('storage.restore')} icon={ArchiveRestore} style={{ marginTop: 14 }} disabled={!!busy || !pass} onPress={() => restore({ passphrase: pass, bytes: unlock?.bytes })} />
        {unlock ? <Button title={t('common.cancel')} variant="text" onPress={() => { setUnlock(null); setPass(''); }} /> : null}
      </Card>
    </>
  ) : null;

  return (
    <Screen>
      <Header title={t('storage.chatBackup')} subtitle={t('storage.e2e')} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 16, marginTop: 8, padding: 16, borderRadius: 16, backgroundColor: colors.accentTint }}>
            <Lock size={20} color={colors.accentText} />
            <AppText variant="caption" style={{ flex: 1, lineHeight: 19 }}>
              {t('storage.backupIntro')}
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
              <SectionLabel>{t('storage.lastBackup')}</SectionLabel>
              <Card>
                <Row icon={CloudUpload} title={when(st.lastBackupAt)} subtitle={st.size ? t('storage.sizeEncrypted', { size: formatBytes(st.size) }) : t('storage.encrypted')} />
                <View style={{ padding: 16, paddingTop: 4 }}>
                  <Button title={t('storage.backUpNow')} onPress={() => void backupNow()} disabled={!!busy} />
                </View>
              </Card>
              <SectionLabel>{t('common.settings')}</SectionLabel>
              <Card>
                <Row icon={CalendarClock} title={t('storage.autoBackup')} right={<View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><ValueText>{st.frequency === 'off' ? t('storage.manual') : freqOptions().find((f) => f.value === st.frequency)?.label ?? t('storage.freqDaily')}</ValueText><ChevronRight size={16} color={colors.textSecondary} /></View>} onPress={() => setFreqOpen(true)} />
                <Row icon={FileDown} title={t('storage.exportFile')} subtitle={t('storage.exportFileSub')} onPress={() => void exportFile()} />
                <Row icon={FileUp} title={t('storage.restoreFile')} subtitle={t('storage.restoreFileSub')} onPress={() => void restoreFromFile()} />
                <Row icon={PowerOff} title={t('storage.turnOff')} subtitle={t('storage.turnOffSub')} danger onPress={() => setOffOpen(true)} />
              </Card>
            </>
          ) : st ? (
            <>
              <SectionLabel>{t('storage.turnOn')}</SectionLabel>
              <Card style={{ padding: 16, gap: 12 }}>
                <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 19 }}>
                  {t('storage.choosePass', { min: MIN_PASSPHRASE })}
                  {foundAt ? ` ${t('storage.replaceWarn')}` : ''}
                </AppText>
                <Field password icon={KeyRound} placeholder={t('storage.passphrase')} value={newPass} onChangeText={(v) => { setNewPass(v); setEnableError(null); }} autoCapitalize="none" autoCorrect={false} editable={!busy && !unlock} />
                <Field password icon={KeyRound} placeholder={t('storage.confirmPass')} value={confirm} onChangeText={(v) => { setConfirm(v); setEnableError(null); }} autoCapitalize="none" autoCorrect={false} editable={!busy && !unlock} />
                <FormError text={enableError ?? (!unlockCard ? error : null)} />
                {/* a forgotten passphrase must not lock backup off forever: a new one replaces the old backup */}
                <Button title={foundAt ? t('storage.replaceTurnOn') : t('storage.turnOnBackUp')} onPress={() => void turnOn()} disabled={!!busy || !!unlock || !newPass || !confirm} />
              </Card>
              <Card style={{ marginTop: 16 }}>
                <Row icon={FileUp} title={t('storage.restoreFile')} subtitle={t('storage.restoreFileSub')} onPress={() => void restoreFromFile()} />
              </Card>
            </>
          ) : (
            <ActivityIndicator style={{ marginTop: 24 }} color={colors.accentText} />
          )}
          {st && owner ? <DriveBackupCard owner={owner} backupOn={st.enabled} onRestoreBytes={restoreBytes} /> : null}
          <BottomInset extra={24} />
        </ScrollView>
      </KeyboardAvoidingView>

      <OptionSheet
        visible={freqOpen}
        title={t('storage.autoBackup')}
        options={freqOptions()}
        value={st?.frequency ?? 'daily'}
        onSelect={(v) => { setFreqOpen(false); if (owner) void mgr.setFrequency(owner, v).then(refresh); }}
        onClose={() => setFreqOpen(false)}
      />
      <ConfirmDialog
        visible={offOpen}
        title={t('storage.turnOffTitle')}
        message={t('storage.turnOffMsg')}
        confirmLabel={t('storage.turnOffConfirm')}
        onConfirm={() => { setOffOpen(false); void run(t('storage.busyTurningOff'), async () => { await mgr.disable(owner!); toast(t('storage.backupOff')); }); }}
        onCancel={() => setOffOpen(false)}
      />
    </Screen>
  );
}
