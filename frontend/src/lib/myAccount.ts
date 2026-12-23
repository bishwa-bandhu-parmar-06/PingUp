import { useEffect, useSyncExternalStore } from 'react';
import { getPerson, registerPeople } from '@/data/people';
import { api, isApiConfigured, type ApiUser } from '@/services/api';

/** My account details for the Profile pages (username, phone, email) — the store only keeps name / About / photo. */
export interface MyAccount { username: string; email: string | null; emailVerified: boolean; mobile: string | null }

let current: MyAccount | null = null;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Keep the cache (and my username everywhere) in step after a change the server confirmed. */
export function setMyAccount(u: Partial<ApiUser>) {
  const base = current ?? { username: getPerson('me').username, email: null, emailVerified: false, mobile: null };
  current = {
    username: u.username ?? base.username,
    email: u.email ?? base.email,
    emailVerified: u.emailVerified ?? (u.email && u.email !== base.email ? false : base.emailVerified),
    mobile: u.mobile !== undefined ? u.mobile : base.mobile,
  };
  if (u.username) registerPeople([{ id: 'me', username: u.username }]);
  emit();
}

/** Forget the signed-out account, so the next sign-in on this phone never shows its email / number. */
export function resetMyAccount() {
  current = null;
  emit();
}

export function reloadMyAccount() {
  if (!isApiConfigured) return Promise.resolve();
  loading ??= api.request<ApiUser>('/users/me').then((u) => setMyAccount(u), () => undefined).finally(() => { loading = null; });
  return loading;
}

/** `null` while the first load is in flight (live) — demo mode has no server, so only the username. */
export function useMyAccount(): MyAccount | null {
  const acc = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => current);
  useEffect(() => { void reloadMyAccount(); }, []);
  if (!isApiConfigured && !acc) return { username: getPerson('me').username, email: null, emailVerified: false, mobile: null };
  return acc;
}
