/** Headless tasks defined before the app loads (index.js), so a cold start from a push finds them. The work is
 *  loaded only when a task runs: app startup stays light. */
import { AppRegistry } from 'react-native';
import type { MessageTaskData } from './messageTask';

/** MessageTaskService.TASK (modules/pingup-notify) */
export const MESSAGE_TASK = 'PingUpMessages';

AppRegistry.registerHeadlessTask(MESSAGE_TASK, () => async (data: MessageTaskData) => {
  try {
    const { runMessageTask } = await import('./messageTask');
    await runMessageTask(data);
  } catch {
    // the plain notification stays
  }
});
