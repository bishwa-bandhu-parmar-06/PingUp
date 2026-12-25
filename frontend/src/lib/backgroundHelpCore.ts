/** "Get calls and messages when PingUp is closed" (Settings › Notifications): the pure part (unit-tested). */

/** Phone makers whose own battery managers stop apps swiped from Recents unless auto-start is allowed. */
const AUTOSTART_MAKERS = ['xiaomi', 'redmi', 'poco', 'oppo', 'realme', 'vivo', 'iqoo', 'oneplus', 'huawei', 'honor', 'asus', 'tecno', 'infinix', 'itel', 'meizu', 'letv'];

export const hasAutostartScreen = (maker: string) => AUTOSTART_MAKERS.includes(maker.trim().toLowerCase());

/** Show the card: on those phones, or wherever Android itself restricts PingUp in the background; not once hidden
 *  (it comes back if the phone starts restricting PingUp). */
export function showBackgroundHelp(o: { maker: string; restricted: boolean; hidden: boolean }): boolean {
  if (o.restricted) return true;
  return hasAutostartScreen(o.maker) && !o.hidden;
}
