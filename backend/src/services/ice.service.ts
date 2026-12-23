import { createHmac } from 'node:crypto';
import type { Config } from '../config/env.js';

export type IceServer = Config['ice']['iceServers'][number];

/** ICE servers for one signed-in user: STUN, plus TURN with shared credentials or, when TURN_SECRET is set,
 *  expiring per-user ones (coturn REST format). */
export function iceServersFor(ice: Config['ice'], userId: string, now = Date.now()): { iceServers: IceServer[]; ttlSeconds: number } {
  if (!ice.turnSecret) return { iceServers: ice.iceServers, ttlSeconds: 3600 };
  const { urls, secret, ttlSeconds } = ice.turnSecret;
  const username = `${Math.floor(now / 1000) + ttlSeconds}:${userId}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  // the app refreshes well before they expire (a call can start just before the refresh)
  return { iceServers: [...ice.iceServers, { urls, username, credential }], ttlSeconds: Math.max(300, Math.floor(ttlSeconds / 2)) };
}
