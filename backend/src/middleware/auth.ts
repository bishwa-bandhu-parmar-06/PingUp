import type { NextFunction, Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { isAccessLive, verifyAccess } from '../services/token.service.js';
import { unauthorized } from '../utils/errors.js';

export interface AuthInfo { userId: string; deviceId: string }

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { auth?: AuthInfo }
  }
}

export const bearer = (header?: string) => (header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined);

/**
 * Verifies the access JWT *and* that its device session is still live (logout / password reset take
 * effect immediately, not after the token's 30-minute lifetime).
 */
export const requireAuth = (ctx: AppContext) => async (req: Request, _res: Response, next: NextFunction) => {
  const token = bearer(req.headers.authorization);
  if (!token) throw unauthorized();
  const claims = verifyAccess(ctx, token);
  if (!(await isAccessLive(ctx, claims))) throw unauthorized('session_revoked', 'You’ve been logged out on this device');
  req.auth = { userId: claims.sub, deviceId: claims.did };
  next();
};

/** `req.auth` is guaranteed after requireAuth. */
export const me = (req: Request) => req.auth!.userId;
