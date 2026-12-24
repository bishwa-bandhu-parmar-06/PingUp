/** Google Drive backup in the background (WorkManager via expo-background-task). Defined at startup by index.js,
 *  so a headless start can run it; the open-app check in DriveBackupHost stays as the fallback. */
import { requireOptionalNativeModule } from 'expo';
import type * as BackgroundTaskNs from 'expo-background-task';
import type * as TaskManagerNs from 'expo-task-manager';

export const DRIVE_TASK = 'pingup-drive-backup';
/** minutes; Android runs it when it allows, never sooner */
const INTERVAL_MIN = 12 * 60;

// a build without these native modules just keeps the open-app path
const libs = (() => {
  if (!requireOptionalNativeModule('ExpoBackgroundTask') || !requireOptionalNativeModule('ExpoTaskManager')) return null;
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    return { bg: require('expo-background-task') as typeof BackgroundTaskNs, tm: require('expo-task-manager') as typeof TaskManagerNs };
    /* eslint-enable @typescript-eslint/no-require-imports */
  } catch {
    return null;
  }
})();

if (libs && !libs.tm.isTaskDefined(DRIVE_TASK)) {
  libs.tm.defineTask(DRIVE_TASK, async () => {
    try {
      // loaded only when the task runs: app startup stays light
      const { driveBackupInBackground } = await import('./drive');
      await driveBackupInBackground();
      return libs.bg.BackgroundTaskResult.Success;
    } catch {
      return libs.bg.BackgroundTaskResult.Failed;
    }
  });
}

/** Registered while Drive backup is on for the signed-in account; removed when off, on logout or wipe. */
export async function syncDriveTask(on: boolean): Promise<void> {
  if (!libs) return;
  try {
    const registered = await libs.tm.isTaskRegisteredAsync(DRIVE_TASK);
    if (on && !registered) await libs.bg.registerTaskAsync(DRIVE_TASK, { minimumInterval: INTERVAL_MIN });
    else if (!on && registered) await libs.bg.unregisterTaskAsync(DRIVE_TASK);
  } catch {
    // the open-app check still uploads when due
  }
}
