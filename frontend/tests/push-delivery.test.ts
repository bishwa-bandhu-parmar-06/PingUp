/// <reference types="node" />
/** Calls and messages while Vaanio is in the background or closed: background help, push ✓✓, no duplicate alerts. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { hasAutostartScreen, hasSamsungSleep, showBackgroundHelp } from '@/lib/backgroundHelpCore';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const NATIVE = 'modules/pingup-notify/android/src/main/java/app/pingup/notify/';

describe('background help card', () => {
  it('shows on phones whose battery manager stops swiped-away apps, until hidden', () => {
    for (const m of ['Xiaomi', 'OPPO', 'realme', 'vivo', 'OnePlus', ' HONOR ']) assert.ok(hasAutostartScreen(m), m);
    for (const m of ['Google', 'samsung', 'motorola', 'Nothing', '']) assert.ok(!hasAutostartScreen(m), m);
    assert.equal(showBackgroundHelp({ maker: 'xiaomi', restricted: false, hidden: false }), true);
    assert.equal(showBackgroundHelp({ maker: 'xiaomi', restricted: false, hidden: true }), false);
    assert.equal(showBackgroundHelp({ maker: 'google', restricted: false, hidden: false }), false);
  });

  it('Samsung (Sleeping apps): the card shows with "Never sleeping apps" instead of auto-start', () => {
    assert.ok(hasSamsungSleep('samsung') && hasSamsungSleep(' Samsung '));
    assert.ok(!hasSamsungSleep('xiaomi'));
    assert.equal(showBackgroundHelp({ maker: 'samsung', restricted: false, hidden: false }), true);
    assert.equal(showBackgroundHelp({ maker: 'samsung', restricted: false, hidden: true }), false);
    const mod = read(`${NATIVE}PingUpNotifyModule.kt`);
    assert.match(mod, /"com\.samsung\.android\.lool" to "com\.samsung\.android\.sm\.battery\.ui\.BatteryActivity"/);
    assert.match(mod, /"com\.samsung\.android\.lool" to "com\.samsung\.android\.sm\.ui\.battery\.BatteryActivity"/);
    const fn = mod.slice(mod.indexOf('Function("openSamsungBattery")'), mod.indexOf('Function("openLockScreenPermissions")'));
    assert.match(fn, /catch \(_: Exception\)/);
    assert.match(read('src/lib/backgroundHelp.ts'), /if \(!mod\?\.openSamsungBattery\?\.\(\)\) mod\?\.openAppDetails\?\.\(\)/);
    assert.match(read('src/app/notifications.tsx'), /oemSteps\.includes\('samsungNeverSleep'\)/);
  });

  it('comes back whenever Android restricts Vaanio in the background, even if hidden', () => {
    assert.equal(showBackgroundHelp({ maker: 'google', restricted: true, hidden: true }), true);
  });

  it('asks for no restricted permission and keeps no messaging service running', () => {
    const manifests = read('app.json') + read('modules/pingup-notify/android/src/main/AndroidManifest.xml');
    assert.ok(!manifests.includes('REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'));
    assert.ok(!read(`${NATIVE}PingUpNotifyModule.kt`).includes('ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'));
  });
});

describe('push and the running app agree', () => {
  it('ACKs are not left to a timer (Android pauses timers in the background)', () => {
    const src = read('src/store/secure.ts');
    const ack = src.slice(src.indexOf('const ackLater'), src.indexOf('const ackLater') + 200);
    assert.ok(!ack.includes('setTimeout'), ack);
    assert.ok(src.includes("listen('relay:delivered'"), 'the push ✓✓ reaches the sender');
  });

  it('one notification per message: the push skips what the app showed, the app replaces the push line quietly', () => {
    const n = read(`${NATIVE}Notifier.kt`);
    assert.match(n, /if \(!preview && messageId != null && wasShown\(ctx, messageId\)\) return/);
    // the chat is re-posted quietly when only a line's text changed
    assert.match(n, /postChat\(ctx, chatId, next, same >= 0\)/);
    assert.match(n, /setOnlyAlertOnce\(quiet\)/);
    const svc = read(`${NATIVE}PingUpMessagingService.kt`);
    assert.match(svc, /DeliveryAck\.sendAsync\(applicationContext, d\["to"\], d\["dk"\]\)/);
    // a reaction keeps one line too: its id comes from noticeId (message id, or the reaction's relay id)
    assert.match(read('src/store/AppStore.tsx'), /messageId: noticeId\(e\)/);
  });

  it('the app tells the server when it goes to the background', () => {
    const b = read('src/lib/appStateBeacon.ts');
    assert.match(b, /emit\('app:state', \{ background: background\(\) \}\)/);
    assert.match(read('src/lib/notifier.ts'), /startAppStateBeacon\(\)/);
  });
});
