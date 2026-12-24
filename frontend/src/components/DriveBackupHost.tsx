import { useEffect } from 'react';
import { AppState } from 'react-native';
import { driveBackupIfDue, driveLinked, driveSettings } from '@/lib/backup/drive';
import { driveTaskWanted } from '@/lib/backup/driveCore';
import { syncDriveTask } from '@/lib/backup/driveTask';
import { setSessionOwner } from '@/lib/sessionOwner';
import { log, storageSupported } from '@/lib/storage/expo';
import { api } from '@/services/api';
import { useApp } from '@/store/AppStore';

/** Google Drive backup when due: on app start and each return to the app. Also keeps the background task
 *  (driveTask.ts) registered to match the settings; this open-app check is its fallback. */
export function DriveBackupHost() {
  const { state, callControls } = useApp();
  const signedIn = state.live && !!callControls.myId;
  useEffect(() => {
    if (!signedIn || !storageSupported) return;
    let stopped = false;
    const check = async () => {
      const id = await api.currentUserId().catch(() => undefined);
      if (!id || stopped) return;
      setSessionOwner(id);
      const s = await driveSettings(id).catch(() => null);
      if (s) await syncDriveTask(driveTaskWanted(s, await driveLinked(id)));
      await driveBackupIfDue(id).catch((e) => log.warn('drive_auto_backup_failed', { err: e }));
    };
    void api.currentUserId().then((id) => { if (id && !stopped) setSessionOwner(id); }, () => {});
    // after the app has settled (the local backup runs first)
    const t = setTimeout(() => void check(), 30_000);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void check(); });
    return () => { stopped = true; clearTimeout(t); sub.remove(); };
  }, [signedIn]);
  return null;
}
