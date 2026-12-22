import { createHmac } from 'node:crypto';
import type { Config } from '../config/env.js';

export type IceServer = Config['ice']['iceServers'][number];

/**
 * The ICE servers one signed-in user gets: STUN, plus TURN — with the shared TURN_USERNAME /
 * TURN_CREDENTIAL, or (TURN_SECRET set) a password only this user can use and only until it expires,
 * in coturn's REST-API format: username "<expiry epoch>:<userId>", credential base64(HMAC-SHA1(secret, username)).
 * `ttlSeconds` tells the app when to fetch fresh ones.
 */
export function iceServersFor(ice: Config['ice'], userId: string, now = Date.now()): { iceServers: IceServer[]; ttlSeconds: number } {
  if (!ice.turnSecret) return { iceServers: ice.iceServers, ttlSeconds: 3600 };
  const { urls, secret, ttlSeconds } = ice.turnSecret;
  const username = `${Math.floor(now / 1000) + ttlSeconds}:${userId}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  // the app refreshes well before they expire (a call can start just before the refresh)
  return { iceServers: [...ice.iceServers, { urls, username, credential }], ttlSeconds: Math.max(300, Math.floor(ttlSeconds / 2)) };
}
