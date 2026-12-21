/**
 * Chat lock — the parts with no native code (so they run under node tests):
 * which chats show where, the unlock session with auto-relock, privacy-safe notifications,
 * and the secret code's salted hash. `lib/chatLock.ts` wires these to SQLite, SecureStore,
 * the device's biometric / screen lock and the app's lifecycle.
 */

/* ---------------- what shows where ---------------- */

/** The normal Chats list, search, archive: everything except locked chats. */
export function withoutLocked<T extends { id: string }>(chats: readonly T[], locked: ReadonlySet<string> | readonly string[]): T[] {
  const set = locked instanceof Set ? locked : new Set(locked as readonly string[]);
  return set.size ? chats.filter((c) => !set.has(c.id)) : [...chats];
}
/** The Locked chats screen: only locked ones. */
export function onlyLocked<T extends { id: string }>(chats: readonly T[], locked: ReadonlySet<string> | readonly string[]): T[] {
  const set = locked instanceof Set ? locked : new Set(locked as readonly string[]);
  return chats.filter((c) => set.has(c.id));
}
/** The "Locked chats (n)" row at the top of Chats: hidden with no locked chats, or when a secret code hides it. */
export function lockedRowVisible(lockedCount: number, opts: { hasSecretCode: boolean; hideRow: boolean }): boolean {
  return lockedCount > 0 && !(opts.hasSecretCode && opts.hideRow);
}

/* ---------------- notifications ---------------- */

export interface NotificationContent { title: string; body: string; personId?: string; href?: string }
/** What a notification for a locked chat says instead: no name, no preview, no photo, no deep link into the chat. */
export const LOCKED_TITLE = 'PingUp';
export const lockedBody = (count = 1) => `${count} new message${count === 1 ? '' : 's'}`;

/**
 * A message notification as it may be shown. For a locked chat the sender, chat name, preview and
 * photo are replaced, and tapping opens Chats (the Locked chats row then asks for authentication).
 */
export function notificationFor(
  n: NotificationContent & { chatId?: string },
  isLocked: (chatId: string) => boolean,
  count = 1,
): NotificationContent & { chatId?: string } {
  if (!n.chatId || !isLocked(n.chatId)) return n;
  return { title: LOCKED_TITLE, body: lockedBody(count), personId: 'pingup', href: '/chats' };
}

/* ---------------- unlock session + auto-relock ---------------- */

/** Coming back after this long in the background locks again (a camera / file picker / Android's own PIN screen is shorter). */
export const BACKGROUND_GRACE_MS = 5_000;

/**
 * Locked chats stay open only while you're inside them: the Locked chats screen and any locked chat
 * "hold" the session. Leaving the last of them, or putting PingUp in the background, locks again.
 */
export function createLockSession(now: () => number = Date.now) {
  let unlocked = false;
  let holds = 0;
  let authenticating = false;
  let wentAway: number | null = null;
  const subs = new Set<() => void>();
  const emit = () => subs.forEach((f) => f());
  const relock = () => { if (unlocked) { unlocked = false; emit(); } };
  return {
    isUnlocked: () => unlocked,
    markUnlocked() { unlocked = true; emit(); },
    relock,
    /** a screen showing locked content; the release function locks again once nothing holds it */
    hold(): () => void {
      holds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds = Math.max(0, holds - 1);
        if (holds === 0) relock();
      };
    },
    /** the system biometric / PIN prompt is up (it pauses the app on some phones: don't count that as leaving) */
    setAuthenticating(v: boolean) { authenticating = v; },
    /** app lifecycle: 'background' | 'inactive' | 'active' */
    onAppState(state: string) {
      if (state === 'background') { if (!authenticating) wentAway ??= now(); return; }
      if (state === 'active') {
        const away = wentAway;
        wentAway = null;
        if (away !== null && now() - away >= BACKGROUND_GRACE_MS) relock();
      }
    },
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
    get holds() { return holds; },
  };
}
export type LockSession = ReturnType<typeof createLockSession>;

/* ---------------- secret code ---------------- */

export const MIN_SECRET_LENGTH = 4;
export const MAX_SECRET_LENGTH = 64;
/** Spaces around it don't count; letters, digits, words and emoji all work (like WhatsApp). */
export const normalizeSecret = (code: string) => code.trim();
export function secretProblem(code: string, confirm?: string): string {
  const c = normalizeSecret(code);
  if (c.length < MIN_SECRET_LENGTH) return `Use at least ${MIN_SECRET_LENGTH} characters`;
  if (c.length > MAX_SECRET_LENGTH) return `Use at most ${MAX_SECRET_LENGTH} characters`;
  if (confirm !== undefined && normalizeSecret(confirm) !== c) return 'Codes don’t match';
  return '';
}

export interface StoredSecret { v: 1; salt: string; hash: string }
type Hash = (text: string) => Promise<string>;
const DOMAIN = 'pingup-chat-lock-secret-v1';
/** Only a salted SHA-256 is kept (in the OS keystore); the code itself is never stored, logged or backed up. */
export async function makeSecret(code: string, salt: string, hash: Hash): Promise<StoredSecret> {
  return { v: 1, salt, hash: await hash(`${DOMAIN}|${salt}|${normalizeSecret(code)}`) };
}
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export async function secretMatches(stored: StoredSecret | null, code: string, hash: Hash): Promise<boolean> {
  if (!stored || stored.v !== 1) return false;
  const c = normalizeSecret(code);
  if (c.length < MIN_SECRET_LENGTH || c.length > MAX_SECRET_LENGTH) return false;
  return safeEqual(stored.hash, await hash(`${DOMAIN}|${stored.salt}|${c}`));
}
export function parseSecret(raw: string | null | undefined): StoredSecret | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<StoredSecret>;
    return s.v === 1 && typeof s.salt === 'string' && typeof s.hash === 'string' ? (s as StoredSecret) : null;
  } catch {
    return null;
  }
}
