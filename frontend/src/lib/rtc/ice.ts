import type { IceServerConfig } from './engine';

const STUN = /^stuns?:[^\s]+$/i;
const TURN = /^turns?:[^\s]+$/i;
export const DEFAULT_STUN = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'];

/**
 * ICE fallback from EXPO_PUBLIC_* (pure — unit tested). The server's /calls/ice-servers wins; this is
 * used only when it returns nothing. Malformed URLs are ignored; TURN needs both username and credential.
 */
export function iceFromEnv(env: Record<string, string | undefined>): IceServerConfig[] {
  const stun = (env.EXPO_PUBLIC_STUN_URL ?? '').split(',').map((s) => s.trim()).filter((s) => STUN.test(s));
  const out: IceServerConfig[] = [{ urls: stun.length ? stun : DEFAULT_STUN }];
  const turn = (env.EXPO_PUBLIC_TURN_URL ?? '').split(',').map((s) => s.trim()).filter((s) => TURN.test(s));
  const username = env.EXPO_PUBLIC_TURN_USERNAME?.trim();
  const credential = env.EXPO_PUBLIC_TURN_CREDENTIAL?.trim();
  if (turn.length && username && credential) out.push({ urls: turn, username, credential });
  return out;
}

export const envIce = () =>
  iceFromEnv({
    EXPO_PUBLIC_STUN_URL: process.env.EXPO_PUBLIC_STUN_URL,
    EXPO_PUBLIC_TURN_URL: process.env.EXPO_PUBLIC_TURN_URL,
    EXPO_PUBLIC_TURN_USERNAME: process.env.EXPO_PUBLIC_TURN_USERNAME,
    EXPO_PUBLIC_TURN_CREDENTIAL: process.env.EXPO_PUBLIC_TURN_CREDENTIAL,
  });
