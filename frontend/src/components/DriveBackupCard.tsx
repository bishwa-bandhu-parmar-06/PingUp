import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Google from 'expo-auth-session/providers/google';
import { ArchiveRestore, CalendarClock, ChevronRight, CloudUpload, HardDrive, Unlink, Wifi } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Card, Row, SectionLabel, Toggle, ValueText } from '@/components/Controls';
import { ConfirmDialog, OptionSheet } from '@/components/Sheets';
import { shortDateTime, t } from '@/i18n';
import { withSystemUi } from '@/lib/appLock';
import {
  downloadFromDrive, driveLinked, driveSettings, listDriveBackups, saveDriveSettings, saveDriveToken, unlinkDrive, uploadToDrive,
} from '@/lib/backup/drive';
import { DRIVE_SCOPE, driveBackupAt, emailFromIdToken, type DriveFrequency, type DriveSettings } from '@/lib/backup/driveCore';
import { log } from '@/lib/storage/expo';
import { GOOGLE_CLIENT_IDS } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const freqOptions = (): { value: DriveFrequency; label: string }[] => [
  { value: 'daily', label: t('accountExtras.freqDaily') },
  { value: 'weekly', label: t('accountExtras.freqWeekly') },
  { value: 'monthly', label: t('accountExtras.freqMonthly') },
  { value: 'off', label: t('accountExtras.freqManualOnly') },
];
const when = (at: number | null) => (at ? shortDateTime(at) : t('common.never'));
const driveError = (e: unknown) => {
  const code = (e as Error)?.message ?? '';
  if (code === 'drive_relink' || code === 'drive_not_linked') return t('accountExtras.driveRelink');
  if (code === 'backup_off') return t('accountExtras.turnOnBackupFirst');
  return t('accountExtras.driveUnreachable');
};
const usable = () => !!GOOGLE_CLIENT_IDS.web && !!GOOGLE_CLIENT_IDS.android && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;

/** Chat backup › Google Drive: the same encrypted file, copied to the app-private Drive folder. */
export function DriveBackupCard({ owner, backupOn, onRestoreBytes }: { owner: string; backupOn: boolean; onRestoreBytes: (bytes: Uint8Array) => void }) {
  if (!usable()) return null;
  return <LiveDriveCard owner={owner} backupOn={backupOn} onRestoreBytes={onRestoreBytes} />;
}

function LiveDriveCard({ owner, backupOn, onRestoreBytes }: { owner: string; backupOn: boolean; onRestoreBytes: (bytes: Uint8Array) => void }) {
  const { toast } = useApp();
  const [s, setS] = useState<DriveSettings | null>(null);
  const [linked, setLinked] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [freqOpen, setFreqOpen] = useState(false);
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  const next = useRef<'upload' | 'restore' | null>(null);
  // the drive.appdata scope only (plus Google's basic sign-in scopes): the app's own hidden Drive folder
  const [request, response, prompt] = Google.useAuthRequest({
    webClientId: GOOGLE_CLIENT_IDS.web,
    androidClientId: GOOGLE_CLIENT_IDS.android,
    scopes: [DRIVE_SCOPE],
    selectAccount: true,
  });

  const refresh = useCallback(async () => {
    setS(await driveSettings(owner));
    setLinked(await driveLinked(owner));
  }, [owner]);
  useEffect(() => {
    let alive = true;
    Promise.all([driveSettings(owner), driveLinked(owner)]).then(([st, l]) => { if (alive) { setS(st); setLinked(l); } }, () => {});
    return () => { alive = false; };
  }, [owner]);

  const run = async (label: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(label);
    try { await fn(); } catch (e) {
      log.warn('drive_backup_failed', { err: e });
      toast(driveError(e));
      if ((e as Error)?.message === 'drive_relink') setLinked(false);
    } finally {
      setBusy(null);
      void refresh().catch(() => {});
    }
  };

  const upload = () => run(t('accountExtras.uploadingDrive'), async () => {
    await uploadToDrive(owner);
    toast(t('accountExtras.backedUpDrive'));
  });
  const restore = () => run(t('accountExtras.lookingDrive'), async () => {
    const [newest] = await listDriveBackups(owner);
    if (!newest) { toast(t('accountExtras.noDriveBackup')); return; }
    const bytes = await downloadFromDrive(owner, newest.id);
    toast(t('accountExtras.foundBackup', { date: when(driveBackupAt(newest)) }));
    onRestoreBytes(bytes);
  });

  // Google answered the account picker / consent screen
  useEffect(() => {
    if (response?.type !== 'success') {
      if (response?.type === 'error') toast(t('accountExtras.googleInterrupted'));
      return;
    }
    const a = response.authentication;
    if (!a?.accessToken) return;
    void (async () => {
      await saveDriveToken(owner, { accessToken: a.accessToken, refreshToken: a.refreshToken, expiresIn: a.expiresIn }, emailFromIdToken(a.idToken));
      const cur = await driveSettings(owner);
      if (cur.frequency === 'off' && next.current === 'upload') await saveDriveSettings(owner, { frequency: 'weekly' });
      setLinked(true);
      const then = next.current;
      next.current = null;
      if (then === 'upload') upload();
      else if (then === 'restore') restore();
      else void refresh();
    })().catch((e) => { log.warn('drive_link_failed', { err: e }); toast(t('accountExtras.couldntLinkDrive')); });
  }, [response]); // eslint-disable-line react-hooks/exhaustive-deps

  const link = (then: 'upload' | 'restore') => {
    next.current = then;
    void withSystemUi(() => prompt()).catch(() => toast(t('accountExtras.couldntOpenGoogle')));
  };

  if (!s) return null;
  return (
    <>
      <SectionLabel>Google Drive</SectionLabel>
      <Card>
        {busy ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 16 }}>
            <ActivityIndicator color={colors.accentText} />
            <AppText color={colors.textSecondary}>{busy}</AppText>
          </View>
        ) : null}
        {linked ? (
          <>
            <Row icon={HardDrive} title={s.accountEmail ?? t('accountExtras.googleAccount')} subtitle={t('accountExtras.lastUpload', { when: when(s.lastUploadAt) })} />
            {backupOn ? (
              <>
                <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
                  <Button title={t('accountExtras.backUpNow')} icon={CloudUpload} variant="secondary" disabled={!!busy} onPress={() => void upload()} />
                </View>
                <Row
                  icon={CalendarClock} title={t('accountExtras.backUpToDrive')}
                  right={<View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><ValueText>{s.frequency === 'off' ? t('accountExtras.manual') : freqOptions().find((f) => f.value === s.frequency)?.label ?? t('accountExtras.freqWeekly')}</ValueText><ChevronRight size={16} color={colors.textSecondary} /></View>}
                  onPress={() => setFreqOpen(true)}
                />
                <Row icon={Wifi} title={t('accountExtras.wifiOnly')} subtitle={t('accountExtras.wifiOnlySub')} right={<Toggle value={s.wifiOnly} onChange={(v) => void saveDriveSettings(owner, { wifiOnly: v }).then(setS)} label={t('accountExtras.wifiOnly')} />} />
              </>
            ) : (
              <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 16, paddingBottom: 12, lineHeight: 18 }}>{t('accountExtras.turnOnBackupAbove')}</AppText>
            )}
            <Row icon={ArchiveRestore} title={t('accountExtras.restoreFromDrive')} subtitle={t('accountExtras.restoreSub')} onPress={() => void restore()} />
            <Row icon={Unlink} title={t('accountExtras.stopDrive')} danger onPress={() => setUnlinkOpen(true)} />
          </>
        ) : (
          <View style={{ padding: 16, gap: 10 }}>
            <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 19 }}>
              {t('accountExtras.driveIntro')}
            </AppText>
            {backupOn ? <Button title={t('accountExtras.backUpToDrive')} icon={CloudUpload} disabled={!request || !!busy} onPress={() => link('upload')} /> : null}
            <Button title={t('accountExtras.restoreFromDrive')} icon={ArchiveRestore} variant="secondary" disabled={!request || !!busy} onPress={() => link('restore')} />
          </View>
        )}
      </Card>
      <OptionSheet
        visible={freqOpen}
        title={t('accountExtras.backUpToDrive')}
        options={freqOptions()}
        value={s.frequency}
        onSelect={(v) => { setFreqOpen(false); void saveDriveSettings(owner, { frequency: v }).then(setS); }}
        onClose={() => setFreqOpen(false)}
      />
      <ConfirmDialog
        visible={unlinkOpen}
        title={t('accountExtras.stopDriveQ')}
        message={t('accountExtras.stopDriveBody')}
        confirmLabel={t('accountExtras.stopAndDelete')}
        onConfirm={() => { setUnlinkOpen(false); void run(t('accountExtras.unlinking'), async () => { await unlinkDrive(owner, true); toast(t('accountExtras.driveOff')); }); }}
        onCancel={() => setUnlinkOpen(false)}
      />
    </>
  );
}
