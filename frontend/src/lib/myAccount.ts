import { useEffect, useSyncExternalStore } from 'react';
import { getPerson, registerPeople } from '@/data/people';
import { onBackOnline } from '@/lib/connectivity';
import { getCatalog } from '@/lib/storage/expo';
import { api, isApiConfigured, type ApiUser } from '@/services/api';

/** My account details for the Profile pages (username, phone, email) — the store only keeps name / About / photo. */
export interface MyAccount { username: string; email: string | null; emailVerified: boolean; mobile: string | null }

let current: MyAccount | null = null;
let loading: Promise<void> | null = null;
/** which sign-in an answer belongs to: one that arrives after signing out is dropped */
let gen = 0;
/** the last known details, so the pages also open offline (forgotten at sign-out) */
const KEY = 'myAccount.v1';
const keep = (v: string) => void getCatalog()?.setPref(KEY, v).catch(() => undefined);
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
  if (isApiConfigured) keep(JSON.stringify(current));
  emit();
}

/** Forget the signed-out account, so the next sign-in on this phone never shows its email / number. */
export function resetMyAccount() {
  gen += 1;
  current = null;
  loading = null;
  keep('');
  emit();
}

export function reloadMyAccount() {
  if (!isApiConfigured) return Promise.resolve();
  if (loading) return loading;
  const mine = gen;
  const p = api.request<ApiUser>('/users/me').then((u) => { if (mine === gen) setMyAccount(u); }, () => undefined).finally(() => { if (loading === p) loading = null; });
  loading = p;
  return p;
}

async function showSaved() {
  if (current || !isApiConfigured) return;
  const mine = gen;
  try {
    const saved = await getCatalog()?.getPref(KEY);
    if (!saved || current || mine !== gen) return;
    current = JSON.parse(saved) as MyAccount;
    emit();
  } catch { /* nothing saved */ }
}

/** `null` until the details are known: from the last time, else the server (asked again once back online) — demo mode has no server, so only the username. */
export function useMyAccount(): MyAccount | null {
  const acc = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => current);
  useEffect(() => {
    void showSaved();
    void reloadMyAccount();
    return onBackOnline(() => void reloadMyAccount());
  }, []);
  if (!isApiConfigured && !acc) return { username: getPerson('me').username, email: null, emailVerified: false, mobile: null };
  return acc;
}
