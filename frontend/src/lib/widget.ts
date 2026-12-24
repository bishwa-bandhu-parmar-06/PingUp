/** Home-screen widget bridge (modules/pingup-widget). Snapshots come from widgetCore: never message text. */
import { requireOptionalNativeModule } from 'expo';
import { createWidgetPusher } from './widgetCore';

interface WidgetNative { update(json: string): Promise<boolean>; clear(): Promise<void> }
const native = requireOptionalNativeModule<WidgetNative>('PingUpWidget');

export const widgetPusher = createWidgetPusher((json) => { void native?.update(json).catch(() => {}); });

export const homeWidget = {
  available: !!native,
  /** logout / clear local data: the widget goes back to "Open PingUp" at once */
  async clear() {
    widgetPusher.reset();
    await native?.clear().catch(() => {});
  },
};
