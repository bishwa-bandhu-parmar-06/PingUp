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
