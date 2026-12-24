import type { IceServerConfig } from './engine';

const STUN = /^stuns?:[^\s]+$/i;
export const DEFAULT_STUN = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'];

/** STUN fallback from EXPO_PUBLIC_STUN_URL (pure — unit tested), used only when the server's /calls/ice-servers
 *  can't be reached. */
export function iceFromEnv(env: Record<string, string | undefined>): IceServerConfig[] {
  const stun = (env.EXPO_PUBLIC_STUN_URL ?? '').split(',').map((s) => s.trim()).filter((s) => STUN.test(s));
  return [{ urls: stun.length ? stun : DEFAULT_STUN }];
}

export const envIce = () => iceFromEnv({ EXPO_PUBLIC_STUN_URL: process.env.EXPO_PUBLIC_STUN_URL });

const TURN = /^turns?:/i;
const urlsOf = (s: IceServerConfig) => (Array.isArray(s.urls) ? s.urls : [s.urls]);
/** a TURN relay with credentials is on the list */
export const hasTurn = (servers: IceServerConfig[]) => servers.some((s) => !!s.username && !!s.credential && urlsOf(s).some((u) => TURN.test(u)));

export type RtcConfig = { iceServers: IceServerConfig[]; iceTransportPolicy: 'all' | 'relay' };
/** Protect IP: relay-only through TURN, so the other side never sees this phone's address.
 *  No relay: refuse rather than silently connect directly. */
export function buildRtcConfig(servers: IceServerConfig[], protectIp: boolean): { ok: true; config: RtcConfig } | { ok: false; reason: 'no_relay' } {
  if (!protectIp) return { ok: true, config: { iceServers: servers, iceTransportPolicy: 'all' } };
  const relays = servers
    .map((s) => ({ ...s, urls: urlsOf(s).filter((u) => TURN.test(u)) }))
    .filter((s) => s.urls.length && s.username && s.credential);
  return relays.length ? { ok: true, config: { iceServers: relays, iceTransportPolicy: 'relay' } } : { ok: false, reason: 'no_relay' };
}


/** TURN passwords expire: the list is asked for again at half its lifetime, and never used past it. */
export interface IceCache { servers: IceServerConfig[]; refreshAt: number; expiresAt: number }
export function cacheIce(servers: IceServerConfig[], ttlSeconds: number | undefined, now: number): IceCache {
  const ttl = ttlSeconds && ttlSeconds > 0 ? ttlSeconds : 3600;
  return { servers, refreshAt: now + ttl * 500, expiresAt: now + ttl * 1000 };
}
/** STUN only: what's left of a list whose TURN passwords have expired */
export const stunOnly = (servers: IceServerConfig[]) => servers.filter((s) => !s.username && !s.credential);
/** the cached list if it doesn't need a refresh yet (null: ask the server) */
export const freshIce = (c: IceCache | undefined, now: number) => (c && now < c.refreshAt ? c.servers : null);
/** the server couldn't be asked: the cached list while its passwords last, else STUN only */
export const fallbackIce = (c: IceCache | undefined, now: number) => (!c ? [] : now < c.expiresAt ? c.servers : stunOnly(c.servers));
