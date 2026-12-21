import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { getMessageDb } from '@/lib/e2ee/device';
import { getCatalog, storageSupported } from '@/lib/storage/expo';
import {
  createLockSession, makeSecret, parseSecret, secretMatches, type StoredSecret,
} from './chatLockCore';

/**
 * Chat lock (WhatsApp-style): a locked chat is hidden from Chats and search on this phone and opens
 * only after the phone's own fingerprint / face / screen lock — or, on a phone without a screen
 * lock, PingUp's secret code. Nothing here is sent to the server.
 *
 * - which chats are locked: SQLite `local_chats.locked`, per signed-in account (and in the encrypted backup)
 * - secret code: salted SHA-256 in the OS keystore only (never in prefs, logs or backups)
 * - "hide the Locked chats row": a pref per account
 */

/* ---------------- state ---------------- */
interface Snap { locked: ReadonlySet<string>; hasSecret: boolean; hideRow: boolean; unlocked: boolean }
let snap: Snap = { locked: new Set(), hasSecret: false, hideRow: false, unlocked: false };
const subs = new Set<() => void>();
/**
 * While a component is rendering (useChatLock → ensureLoaded) the snapshot may change, but other
 * components must not be told synchronously — React forbids updating one component while rendering
 * another. Those notifications are delivered right after, in a microtask.
 */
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
const ownerKey = (o: string) => o.replace(/[^A-Za-z0-9._-]/g, '_');
const secretKey = (o: string) => `pingup.chatlock.secret.${ownerKey(o)}`;
const hidePref = (o: string) => `chatLock.hideRow.${o}`;
const SECURE: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/** the account the cache belongs to ('' = not signed in / demo: kept in memory only) */
let loadedFor: string | null = null;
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
  const hasSecret = !!parseSecret(secret);
  emit({ locked: new Set([...stored, ...legacy]), hasSecret, hideRow: hasSecret && hide === '1' });
}

/** (Re)load when the signed-in account changes; a different account never sees another's locks. */
function ensureLoaded() {
  const owner = currentOwner();
  if (owner === loadedFor) return;
  loadedFor = owner;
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
    await SecureStore.setItemAsync(secretKey(currentOwner() || 'local'), JSON.stringify(s), SECURE);
    emit({ hasSecret: true });
  },
  async removeSecret() {
    const o = currentOwner() || 'local';
    await SecureStore.deleteItemAsync(secretKey(o), SECURE).catch(() => undefined);
    await getCatalog().setPref(hidePref(o), '0').catch(() => undefined);
    emit({ hasSecret: false, hideRow: false });
  },
  async checkSecret(code: string): Promise<boolean> {
    if (!snap.hasSecret) return false;
    const raw = await SecureStore.getItemAsync(secretKey(currentOwner() || 'local'), SECURE).catch(() => null);
    return secretMatches(parseSecret(raw) as StoredSecret | null, code, sha256);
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
  try {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage, disableDeviceFallback: false, cancelLabel: 'Cancel' });
    if (r.success) return 'ok';
    return r.error === 'not_enrolled' || r.error === 'not_available' || r.error === 'passcode_not_set' ? 'unavailable' : 'cancel';
  } catch {
    return 'unavailable';
  } finally {
    // the prompt's own pause / resume has already been delivered by now
    setTimeout(() => lockSession.setAuthenticating(false), 800);
  }
}

/* ---------------- hooks ---------------- */
export function useChatLock(): Snap {
  hookAppState();
  ensureLoaded();
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => snap);
}

/**
 * A screen showing locked content (Locked chats, a locked chat) keeps the session open while it's
 * mounted; leaving the last one locks again. If the session ends while it's showing (PingUp went to
 * the background), `onRelock` takes the user to the unlock screen.
 */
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
