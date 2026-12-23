/// <reference types="node" />
/** App lock (4-digit PIN, no biometrics): PIN hashing, auto-lock timing, the lock session and the failed-attempt
 *  cooldown. Pure TS — run with `npm test`. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  AUTO_LOCK_MS, DEFAULT_AUTO_LOCK, SYSTEM_UI_GRACE_MS, callMayShowOverLock, createAppLockSession, hashAppLockPin, isAppLockPin, makePinRecord,
  parseAutoLock, parsePinRecord, pinMatches, shouldLockOnResume,
} from '@/lib/appLockCore';
import {
  BASE_COOLDOWN_MS, FREE_ATTEMPTS, attemptsLeft, formatCooldown, initialLockout, isLocked, registerFailure, registerSuccess, remainingMs,
} from '@/lib/pinLockout';

const SALT_A = '0123456789abcdef0123456789abcdef';
const SALT_B = 'fedcba9876543210fedcba9876543210';

describe('App lock · PIN hashing & verification', () => {
  it('accepts only exactly 4 digits', () => {
    for (const ok of ['0000', '1234', '9876']) assert.ok(isAppLockPin(ok), ok);
    for (const bad of ['', '123', '12345', '12a4', ' 1234', '１２３４', '12.4']) assert.ok(!isAppLockPin(bad), bad);
    assert.throws(() => makePinRecord('123', SALT_A));
    assert.throws(() => makePinRecord('1234', 'short'));
  });

  it('the correct PIN passes, a wrong one fails', () => {
    const rec = makePinRecord('4821', SALT_A);
    assert.ok(pinMatches(rec, '4821'));
    for (const wrong of ['4820', '1284', '0000', '482', '48210', '']) assert.ok(!pinMatches(rec, wrong), wrong);
    assert.ok(!pinMatches(null, '4821'));
  });

  it('never stores the PIN in plain text, and the salt changes the hash', () => {
    const rec = makePinRecord('4821', SALT_A);
    const stored = JSON.stringify(rec);
    assert.ok(!stored.includes('4821'), 'stored record must not contain the PIN');
    assert.match(rec.hash, /^[0-9a-f]{64}$/);
    assert.notEqual(rec.hash, hashAppLockPin('4821', SALT_B));
    assert.notEqual(makePinRecord('4821', SALT_B).hash, rec.hash);
    // domain-separated: not a bare SHA-256 of the PIN or of salt+PIN
    const plain = (t: string) => createHash('sha256').update(t).digest('hex');
    for (const naive of [plain('4821'), plain(SALT_A + '4821'), plain(`${SALT_A}:4821`)]) assert.notEqual(rec.hash, naive);
  });

  it('round-trips through storage and rejects garbled records', () => {
    const rec = makePinRecord('1357', SALT_A);
    const back = parsePinRecord(JSON.stringify(rec));
    assert.deepEqual(back, rec);
    assert.ok(pinMatches(back, '1357'));
    for (const raw of [null, '', 'nope', '{}', '{"v":2,"salt":"a","hash":"b"}', JSON.stringify({ ...rec, hash: 'zz' }), JSON.stringify({ v: 1, salt: SALT_A, hash: '1357' })]) {
      assert.equal(parsePinRecord(raw), null, String(raw));
    }
  });
});

describe('App lock · auto-lock timing', () => {
  const T0 = 1_700_000_000_000;

  it('maps the three options to their delays, 1 minute by default', () => {
    assert.equal(AUTO_LOCK_MS.immediate, 0);
    assert.equal(AUTO_LOCK_MS['1m'], 60_000);
    assert.equal(AUTO_LOCK_MS['30m'], 1_800_000);
    assert.equal(DEFAULT_AUTO_LOCK, '1m');
    assert.equal(parseAutoLock('30m'), '30m');
    assert.equal(parseAutoLock(null), '1m');
    assert.equal(parseAutoLock('5m'), '1m');
  });

  it('Immediately: any trip to the background locks', () => {
    assert.ok(shouldLockOnResume(T0, T0, AUTO_LOCK_MS.immediate));
    assert.ok(shouldLockOnResume(T0, T0 + 200, AUTO_LOCK_MS.immediate));
  });

  it('After 1 minute: locks at ≥ 60 s away, not before', () => {
    assert.ok(!shouldLockOnResume(T0, T0 + 59_999, AUTO_LOCK_MS['1m']));
    assert.ok(shouldLockOnResume(T0, T0 + 60_000, AUTO_LOCK_MS['1m']));
    assert.ok(shouldLockOnResume(T0, T0 + 10 * 60_000, AUTO_LOCK_MS['1m']));
  });

  it('After 30 minutes: locks at ≥ 30 min away, not before', () => {
    assert.ok(!shouldLockOnResume(T0, T0 + 29 * 60_000, AUTO_LOCK_MS['30m']));
    assert.ok(!shouldLockOnResume(T0, T0 + 30 * 60_000 - 1, AUTO_LOCK_MS['30m']));
    assert.ok(shouldLockOnResume(T0, T0 + 30 * 60_000, AUTO_LOCK_MS['30m']));
  });

  it('never went to the background → no lock; clock moved backwards → lock (fail closed)', () => {
    assert.ok(!shouldLockOnResume(null, T0, 0));
    assert.ok(shouldLockOnResume(T0, T0 - 5_000, AUTO_LOCK_MS['30m']));
  });
});

describe('App lock · lock session', () => {
  const clock = () => {
    let t = 1_000_000;
    return { now: () => t, advance: (ms: number) => { t += ms; } };
  };

  it('cold start locks only when enabled', () => {
    const on = createAppLockSession();
    assert.equal(on.get().ready, false);
    on.coldStart({ enabled: true, delay: '1m' });
    assert.deepEqual({ ready: on.get().ready, locked: on.get().locked }, { ready: true, locked: true });
    const off = createAppLockSession();
    off.coldStart({ enabled: false, delay: '1m' });
    assert.equal(off.get().locked, false);
  });

  it('covers in the background and locks on return after the delay', () => {
    const c = clock();
    const s = createAppLockSession(c.now);
    s.coldStart({ enabled: true, delay: '1m' });
    s.unlock();
    s.onAppState('background');
    assert.equal(s.get().covered, true);
    c.advance(30_000);
    s.onAppState('active');
    assert.deepEqual({ locked: s.get().locked, covered: s.get().covered }, { locked: false, covered: false });
    s.onAppState('background');
    c.advance(61_000);
    s.onAppState('active');
    assert.equal(s.get().locked, true);
  });

  it('Immediately locks on every return; 30 min survives a short trip', () => {
    const c = clock();
    const s = createAppLockSession(c.now);
    s.coldStart({ enabled: true, delay: 'immediate' });
    s.unlock();
    s.onAppState('background');
    c.advance(1);
    s.onAppState('active');
    assert.equal(s.get().locked, true);
    s.unlock();
    s.setDelay('30m');
    s.onAppState('background');
    c.advance(5 * 60_000);
    s.onAppState('active');
    assert.equal(s.get().locked, false);
  });

  it('a system screen PingUp opened (permission prompt, phone lock) gets a grace even with Immediately', () => {
    const c = clock();
    const s = createAppLockSession(c.now);
    s.coldStart({ enabled: true, delay: 'immediate' });
    s.unlock();
    const done = s.expectSystemUi();
    s.onAppState('background');
    c.advance(8_000);
    done();
    s.onAppState('active');
    assert.equal(s.get().locked, false, 'answering the prompt is not leaving PingUp');
    // left PingUp from that screen and came back much later: locks
    const done2 = s.expectSystemUi();
    s.onAppState('background');
    done2();
    c.advance(SYSTEM_UI_GRACE_MS);
    s.onAppState('active');
    assert.equal(s.get().locked, true);
    // the grace belongs to that trip only: the next plain trip locks at once again
    s.unlock();
    s.onAppState('background');
    c.advance(1);
    s.onAppState('active');
    assert.equal(s.get().locked, true);
  });

  it('times the first background, ignores "inactive", and stays locked until unlocked', () => {
    const c = clock();
    const s = createAppLockSession(c.now);
    s.coldStart({ enabled: true, delay: '1m' });
    s.unlock();
    s.onAppState('background');
    c.advance(40_000);
    s.onAppState('background'); // duplicate event must not restart the timer
    s.onAppState('inactive');
    c.advance(30_000);
    s.onAppState('active');
    assert.equal(s.get().locked, true);
    s.onAppState('background');
    s.onAppState('active');
    assert.equal(s.get().locked, true, 'a locked app stays locked across trips');
  });

  it('a disabled lock never locks or covers; enabling in Settings starts unlocked', () => {
    const c = clock();
    const s = createAppLockSession(c.now);
    s.coldStart({ enabled: false, delay: 'immediate' });
    s.onAppState('background');
    assert.equal(s.get().covered, false);
    c.advance(3_600_000);
    s.onAppState('active');
    assert.equal(s.get().locked, false);
    s.enabled('immediate');
    assert.deepEqual({ enabled: s.get().enabled, locked: s.get().locked }, { enabled: true, locked: false });
    s.coldStart({ enabled: true, delay: '1m' });
    s.disabled();
    assert.deepEqual({ enabled: s.get().enabled, locked: s.get().locked }, { enabled: false, locked: false });
  });

  it('notifies subscribers only on real changes', () => {
    const s = createAppLockSession();
    let n = 0;
    const off = s.subscribe(() => { n += 1; });
    s.coldStart({ enabled: true, delay: '1m' });
    s.setDelay('1m');
    s.onAppState('inactive');
    assert.equal(n, 1);
    off();
    s.unlock();
    assert.equal(n, 1);
  });

  it('a ringing or answered call may show over the lock, only on the call screen', () => {
    assert.ok(callMayShowOverLock('/call/incoming', { incoming: true, active: false }));
    assert.ok(callMayShowOverLock('/call/voice', { incoming: false, active: true }));
    assert.ok(callMayShowOverLock('/call/group', { incoming: false, active: true }));
    assert.ok(!callMayShowOverLock('/chats', { incoming: true, active: true }));
    assert.ok(!callMayShowOverLock('/call/voice', { incoming: false, active: false }));
  });
});

describe('App lock · failed-attempt cooldown', () => {
  it('5 wrong PINs → a 30 s cooldown with a countdown', () => {
    const t = 5_000_000;
    let s = initialLockout;
    for (let i = 1; i < FREE_ATTEMPTS; i++) {
      s = registerFailure(s, t);
      assert.ok(!isLocked(s, t), `attempt ${i} must not lock`);
      assert.equal(attemptsLeft(s), FREE_ATTEMPTS - i);
    }
    s = registerFailure(s, t);
    assert.equal(FREE_ATTEMPTS, 5);
    assert.equal(BASE_COOLDOWN_MS, 30_000);
    assert.ok(isLocked(s, t));
    assert.equal(remainingMs(s, t), 30_000);
    assert.equal(formatCooldown(remainingMs(s, t)), '30s');
    assert.equal(formatCooldown(remainingMs(s, t + 12_400)), '18s');
    assert.ok(!isLocked(s, t + 30_000), 'unlocks when the 30 s are up');
  });

  it('a further miss after the cooldown waits longer; a correct PIN resets the counter', () => {
    const t = 5_000_000;
    let s = initialLockout;
    for (let i = 0; i < FREE_ATTEMPTS; i++) s = registerFailure(s, t);
    s = registerFailure(s, t + 30_000);
    assert.equal(remainingMs(s, t + 30_000), 60_000);
    s = registerSuccess();
    assert.deepEqual(s, initialLockout);
    assert.equal(attemptsLeft(s), FREE_ATTEMPTS);
  });
});

describe('App lock · separation', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', 'src', p), 'utf8');

  it('App lock never uses fingerprint / biometrics', () => {
    for (const p of ['lib/appLockCore.ts', 'lib/appLock.ts', 'services/pinVault.ts', 'components/AppLockOverlay.tsx', 'components/PinPad.tsx', 'app/app-lock.tsx']) {
      const code = src(p).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      assert.ok(!/local-authentication|LocalAuthentication|Fingerprint/.test(code), `${p} must not use biometrics`);
    }
  });

  it('keeps its PIN in its own keystore entry, apart from Chat lock and backups', () => {
    const vault = src('services/pinVault.ts');
    assert.match(vault, /'pingup\.applock\.pin\.v1'/);
    assert.ok(!/chatlock/i.test(vault.replace(/\/\*[\s\S]*?\*\//g, '')));
    for (const p of ['lib/backup/manager.ts', 'lib/backup/format.ts', 'lib/backup/device.ts']) {
      assert.ok(!src(p).includes('applock') && !src(p).includes('pinVault'), `${p} must not export the App lock PIN`);
    }
  });
});

describe('App lock · cooldown vs. the phone clock', () => {
  it('setting the clock back never stretches a cooldown past its own length', async () => {
    const { normalizeLockout } = await import('@/lib/pinLockout');
    let s = initialLockout;
    for (let i = 0; i < FREE_ATTEMPTS; i++) s = registerFailure(s, 1_000_000);
    assert.equal(s.lockedAt, 1_000_000);
    const back = normalizeLockout(s, 1_000_000 - 5 * 3_600_000); // clock moved 5 h back
    assert.equal(back.lockedUntil - (1_000_000 - 5 * 3_600_000), BASE_COOLDOWN_MS);
    // a stored deadline beyond the 1 h cap (no lockedAt, tampered) is capped
    const capped = normalizeLockout({ failures: 9, lockedUntil: 50 * 3_600_000 }, 0);
    assert.ok(capped.lockedUntil <= 3_600_000);
  });
  it('setting the clock forward doesn’t end a cooldown while the app runs', async () => {
    const { createCooldownGuard } = await import('@/lib/pinLockout');
    let mono = 0;
    const guard = createCooldownGuard(() => mono);
    let s = initialLockout;
    for (let i = 0; i < FREE_ATTEMPTS; i++) s = registerFailure(s, 1_000_000);
    s = guard.apply(s, 1_000_000);
    mono += 1000; // 1 s really passed, but the clock jumped a day ahead
    const later = guard.apply(s, 1_000_000 + 86_400_000);
    assert.ok(isLocked(later, 1_000_000 + 86_400_000));
    assert.equal(remainingMs(later, 1_000_000 + 86_400_000), BASE_COOLDOWN_MS - 1000);
    guard.clear();
    assert.ok(!isLocked(guard.apply(s, 1_000_000 + 86_400_000), 1_000_000 + 86_400_000));
  });
});
