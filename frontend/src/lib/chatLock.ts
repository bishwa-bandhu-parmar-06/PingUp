import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { appLockSession } from '@/lib/appLock';
import { t } from '@/i18n';
import { getMessageDb } from '@/lib/e2ee/device';
import { getCatalog, storageSupported } from '@/lib/storage/expo';
import {
  chatLockSecureKeys, createLockSession, makeSecret, parseSearchChecks, parseSecret, secretMatches, secretProblem, takeSearchCheck, type StoredSecret,
} from './chatLockCore';
import { createCooldownGuard, parseLockout, registerFailure, registerSuccess, type LockoutState } from './pinLockout';

/** Chat lock: a locked chat is hidden and opens only with the phone's own lock, or PingUp's secret code if it has
 *  none. */

/* ---------------- state ---------------- */
interface Snap { locked: ReadonlySet<string>; hasSecret: boolean; hideRow: boolean; unlocked: boolean }
let snap: Snap = { locked: new Set(), hasSecret: false, hideRow: false, unlocked: false };
const subs = new Set<() => void>();
/** During a render the snapshot may change, but other components must be told later: React forbids updating them
 *  mid-render. */
let inRender = false;
let notifyQueued = false;
const notify = () => subs.forEach((f) => f());
const emit = (patch: Partial<Snap>) => {
  snap = { ...snap, ...patch };
  if (!inRender) return notify();
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => { notifyQueued = false; notify(); });
};

export const lockSession = createLockSession();
lockSession.subscribe(() => emit({ unlocked: lockSession.isUnlocked() }));

let appStateHooked = false;
function hookAppState() {
  if (appStateHooked) return;
  appStateHooked = true;
  AppState.addEventListener('change', (s) => lockSession.onAppState(s));
}

/* ---------------- loading (per account) ---------------- */
const LEGACY_PREFS = 'chatPrefs.v1';
const secretKey = (o: string) => chatLockSecureKeys(o).secret;
const lockoutKey = (o: string) => chatLockSecureKeys(o).lockout;
const searchKey = (o: string) => chatLockSecureKeys(o).searchChecks;
async function matches(owner: string, code: string): Promise<boolean> {
  const raw = await SecureStore.getItemAsync(secretKey(owner), SECURE).catch(() => null);
  return secretMatches(parseSecret(raw) as StoredSecret | null, code, sha256);
}
export interface SecretCheck { ok: boolean; lockout: LockoutState }
/** per account: a cooldown survives the phone's clock being moved while PingUp runs (see createCooldownGuard) */
const guards = new Map<string, ReturnType<typeof createCooldownGuard>>();
const guardFor = (o: string) => {
  let g = guards.get(o);
  if (!g) { g = createCooldownGuard(); guards.set(o, g); }
  return g;
};
async function readLockout(o: string): Promise<LockoutState> {
  return guardFor(o).apply(parseLockout(await SecureStore.getItemAsync(lockoutKey(o), SECURE).catch(() => null)));
}
const hidePref = (o: string) => `chatLock.hideRow.${o}`;
const SECURE: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/** the account the cache belongs to ('' = not signed in / demo: kept in memory only) */
let loadedFor: string | null = null;
/** the locked list for `loadedFor` has been read (an empty list before that is not the real one) */
let lockedReady = false;
const currentOwner = () => (storageSupported ? getMessageDb().owner ?? '' : '');

/** Chats locked before Chat lock moved to SQLite (an old prefs list): move them over once, then forget the old list. */
async function migrateLegacy(owner: string): Promise<string[]> {
  const raw = await getCatalog().getPref(LEGACY_PREFS).catch(() => undefined);
  if (!raw) return [];
  try {
    const p = JSON.parse(raw) as { locked?: unknown; media?: unknown };
    const legacy = Array.isArray(p.locked) ? p.locked.filter((x): x is string => typeof x === 'string') : [];
    // nothing old left (only the media choices): done
    if (Object.keys(p).every((k) => k === 'media')) return [];
    const db = getMessageDb();
    for (const id of legacy) await db.setLocked(id, true);
    // keep only the media choices: every older list in this pref is dropped
    await getCatalog().setPref(LEGACY_PREFS, JSON.stringify({ media: p.media ?? {} }));
    void owner;
    return legacy;
  } catch {
    return [];
  }
}

async function load(owner: string) {
  if (!owner) return;
  const db = getMessageDb();
  const [stored, legacy, secret, hide] = await Promise.all([
    db.lockedChats().catch(() => [] as string[]),
    migrateLegacy(owner),
    SecureStore.getItemAsync(secretKey(owner), SECURE).catch(() => null),
    getCatalog().getPref(hidePref(owner)).catch(() => undefined),
  ]);
  if (loadedFor !== owner) return; // signed out / switched meanwhile
  lockedReady = true;
  const hasSecret = !!parseSecret(secret);
  emit({ locked: new Set([...stored, ...legacy]), hasSecret, hideRow: hasSecret && hide === '1' });
}

/** (Re)load when the signed-in account changes; a different account never sees another's locks. */
function ensureLoaded() {
  const owner = currentOwner();
  if (owner === loadedFor) return;
  loadedFor = owner;
  lockedReady = !owner; // signed out / demo: nothing is locked, and nothing to read
  inRender = true; // called from a render: defer the notifications (see emit)
  try {
    emit({ locked: new Set(), hasSecret: false, hideRow: false });
  } finally {
    inRender = false;
  }
  // relocking tells useLockHold screens to navigate: never during a render. The new account's locked
  // list is already empty, so nothing locked can show in between.
  queueMicrotask(() => lockSession.relock());
  void load(owner);
}

/* ---------------- public API ---------------- */
export const chatLock = {
  isLocked: (chatId: string) => snap.locked.has(chatId),
  lockedIds: () => snap.locked,
  /** whether `lockedIds()` is this account's real list yet (starts loading it if needed) */
  ready() {
    ensureLoaded();
    return lockedReady;
  },
  /** ready() for this account: its database is open, so an empty list really means nothing locked */
  readyFor(id: string) {
    return chatLock.ready() && !!id && (!storageSupported || currentOwner() === id);
  },
  /** this account's locked list is known (live: its database is open; demo: always) */
  known(myId: string, live: boolean) {
    return live ? chatLock.readyFor(myId) : chatLock.ready();
  },
  /** any change (locked chats, unlock state…) */
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
  /** after the device / secret-code check passed */
  setLocked(chatId: string, on: boolean) {
    const next = new Set(snap.locked);
    if (on) next.add(chatId); else next.delete(chatId);
    emit({ locked: next });
    if (currentOwner()) void getMessageDb().setLocked(chatId, on).catch(() => undefined);
  },
  /** a chat that's gone (deleted) is no longer locked */
  forget(chatId: string) { if (snap.locked.has(chatId)) chatLock.setLocked(chatId, false); },

  /* secret code */
  async setSecret(code: string) {
    const salt = Array.from(await Crypto.getRandomBytesAsync(16), (b) => b.toString(16).padStart(2, '0')).join('');
    const s = await makeSecret(code, salt, sha256);
    const o = currentOwner() || 'local';
    await SecureStore.setItemAsync(secretKey(o), JSON.stringify(s), SECURE);
    // a new code starts with a clean slate
    await SecureStore.deleteItemAsync(lockoutKey(o), SECURE).catch(() => undefined);
    emit({ hasSecret: true });
  },
  async removeSecret() {
    const o = currentOwner() || 'local';
    await SecureStore.deleteItemAsync(secretKey(o), SECURE).catch(() => undefined);
    await SecureStore.deleteItemAsync(lockoutKey(o), SECURE).catch(() => undefined);
    await SecureStore.deleteItemAsync(searchKey(o), SECURE).catch(() => undefined);
    await getCatalog().setPref(hidePref(o), '0').catch(() => undefined);
    emit({ hasSecret: false, hideRow: false });
  },
  /** The secret-code screen: wrong codes count towards a cooldown (5 free tries, then 30 s doubling up to an hour),
   *  kept in the keystore so restarting the app doesn't reset it. Nothing is checked while the cooldown runs. */
  async checkSecret(code: string): Promise<SecretCheck> {
    if (!snap.hasSecret) return { ok: false, lockout: registerSuccess() };
    const o = currentOwner() || 'local';
    const lockout = await readLockout(o);
    if (lockout.lockedUntil > Date.now()) return { ok: false, lockout };
    if (await matches(o, code)) {
      if (lockout.failures) await SecureStore.setItemAsync(lockoutKey(o), JSON.stringify(registerSuccess()), SECURE).catch(() => undefined);
      guardFor(o).clear();
      return { ok: true, lockout: registerSuccess() };
    }
    const next = guardFor(o).apply(registerFailure(lockout));
    await SecureStore.setItemAsync(lockoutKey(o), JSON.stringify(next), SECURE).catch(() => undefined);
    return { ok: false, lockout: next };
  },
  /** Search: the typed text opens Locked chats when it is the code. Never counts as a wrong code, but is limited
   *  (SEARCH_CHECKS_PER_HOUR, persisted) and skipped during a cooldown. */
  async checkSecretFromSearch(term: string): Promise<boolean> {
    if (!snap.hasSecret || secretProblem(term)) return false; // not code-shaped: nothing to check
    const o = currentOwner() || 'local';
    const lockout = await readLockout(o);
    if (lockout.lockedUntil > Date.now()) return false;
    const budget = takeSearchCheck(parseSearchChecks(await SecureStore.getItemAsync(searchKey(o), SECURE).catch(() => null)));
    if (!budget.allowed) return false;
    await SecureStore.setItemAsync(searchKey(o), JSON.stringify(budget.next), SECURE).catch(() => undefined);
    return matches(o, term);
  },
  async setHideRow(on: boolean) {
    if (on && !snap.hasSecret) return;
    emit({ hideRow: on });
    await getCatalog().setPref(hidePref(currentOwner() || 'local'), on ? '1' : '0').catch(() => undefined);
  },
};

const sha256 = (text: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text);

/* ---------------- the phone's own lock ---------------- */
/** Does this phone have a fingerprint / face / PIN / pattern / password set up? */
export async function deviceLockAvailable(): Promise<boolean> {
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    return level !== LocalAuthentication.SecurityLevel.NONE;
  } catch {
    return false;
  }
}
/** The system prompt: biometrics, falling back to the phone's PIN / pattern / password. */
export async function authenticateWithDevice(promptMessage: string): Promise<'ok' | 'cancel' | 'unavailable'> {
  lockSession.setAuthenticating(true);
  // the phone's PIN / pattern screen pauses PingUp: App lock ("Immediately") mustn't count that as leaving
  const systemUiDone = appLockSession.expectSystemUi();
  try {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage, disableDeviceFallback: false, cancelLabel: t('common.cancel') });
    if (r.success) return 'ok';
    return r.error === 'not_enrolled' || r.error === 'not_available' || r.error === 'passcode_not_set' ? 'unavailable' : 'cancel';
  } catch {
    return 'unavailable';
  } finally {
    // the prompt's own pause / resume has already been delivered by now
    setTimeout(() => { lockSession.setAuthenticating(false); systemUiDone(); }, 800);
  }
}

/* ---------------- hooks ---------------- */
export function useChatLock(): Snap {
  hookAppState();
  ensureLoaded();
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => snap);
}

/** A screen showing locked content (Locked chats, a locked chat) keeps the session open while it's mounted; leaving
 *  the last one locks again. */
export function useLockHold(active: boolean, onRelock: () => void) {
  useEffect(() => {
    if (!active) return;
    const release = lockSession.hold();
    const unsub = lockSession.subscribe(() => { if (!lockSession.isUnlocked()) onRelock(); });
    return () => { unsub(); release(); };
    // onRelock is a navigation callback: re-subscribing for a new closure isn't needed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}
