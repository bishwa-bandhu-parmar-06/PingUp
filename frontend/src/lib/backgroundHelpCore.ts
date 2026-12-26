/** "Get calls and messages when Vaanio is closed" (Settings › Notifications): the pure part (unit-tested). */

/** Phone makers whose own battery managers stop apps swiped from Recents unless auto-start is allowed. */
const AUTOSTART_MAKERS = ['xiaomi', 'redmi', 'poco', 'oppo', 'realme', 'vivo', 'iqoo', 'oneplus', 'huawei', 'honor', 'asus', 'tecno', 'infinix', 'itel', 'meizu', 'letv'];

export const hasAutostartScreen = (maker: string) => AUTOSTART_MAKERS.includes(maker.trim().toLowerCase());

/** Xiaomi phones (MIUI / HyperOS) also hide the call screen over the lock screen until "Show on lock screen" and
 *  "Display pop-up windows while running in the background" are allowed (Other permissions). */
const LOCK_SCREEN_MAKERS = ['xiaomi', 'redmi', 'poco'];
export const hasLockScreenPermission = (maker: string) => LOCK_SCREEN_MAKERS.includes(maker.trim().toLowerCase());

/** Samsung (One UI) puts apps into "Sleeping apps" / "Deep sleeping apps": no pushes handled, no background starts. */
export const hasSamsungSleep = (maker: string) => maker.trim().toLowerCase() === 'samsung';

/** Show the card: on those phones, or wherever Android itself restricts Vaanio in the background; not once hidden
 *  (it comes back if the phone starts restricting Vaanio). */
export function showBackgroundHelp(o: { maker: string; restricted: boolean; hidden: boolean }): boolean {
  if (o.restricted) return true;
  return (hasAutostartScreen(o.maker) || hasSamsungSleep(o.maker)) && !o.hidden;
}
