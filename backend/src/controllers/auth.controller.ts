import type { Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import { clientIp } from '../middleware/rateLimit.js';
import * as auth from '../services/auth.service.js';
import { listDevices, revokeAllForUser, revokeByRefreshToken, revokeFamily, rotateRefresh } from '../services/token.service.js';
import { getMe } from '../services/user.service.js';
import {
  availabilitySchema, completeProfileSchema, emailChangeRequestSchema, emailChangeSchema, emailVerifySchema, googleLinkCodeSchema, googleLinkMeSchema, googleLinkSchema, googleSchema, loginSchema, logoutSchema, mobileSchema,
  otpRequestSchema, otpVerifySchema, refreshSchema, resetSchema, resetVerifySchema, setPasswordSchema, signupSchema, usernameSchema,
} from '../validators/auth.js';
import { parse } from '../validators/common.js';
import { logger } from '../utils/logger.js';

export const authController = (ctx: AppContext) => ({
  signup: async (req: Request, res: Response) => {
    const body = parse(signupSchema, req.body);
    res.status(201).json(await auth.signup(ctx, body));
  },

  availability: async (req: Request, res: Response) => {
    res.json(await auth.availability(ctx, parse(availabilitySchema, req.query)));
  },

  login: async (req: Request, res: Response) => {
    const b = parse(loginSchema, req.body);
    res.json(await auth.loginWithPassword(ctx, b.identifier, b.password, b.device, clientIp(req)));
  },

  google: async (req: Request, res: Response) => {
    const b = parse(googleSchema, req.body);
    const r = await auth.signInWithGoogle(ctx, b.idToken, b.device);
    res.status(r.isNewUser ? 201 : 200).json(r);
  },

  /** google_link_requires_verification → prove the existing account (password or emailed code) and link. */
  googleLink: async (req: Request, res: Response) => {
    res.json(await auth.linkGoogle(ctx, parse(googleLinkSchema, req.body), clientIp(req)));
  },

  googleLinkCode: async (req: Request, res: Response) => {
    await auth.requestGoogleLinkCode(ctx, parse(googleLinkCodeSchema, req.body).idToken, clientIp(req));
    res.json({ ok: true, message: auth.OTP_SENT_MESSAGE, expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },

  /* Settings › Account › Sign-in methods ------------------------------------------ */
  methods: async (req: Request, res: Response) => {
    res.json(await auth.signInMethods(ctx, me(req), req.auth!.deviceId));
  },
  linkGoogleToMe: async (req: Request, res: Response) => {
    res.json(await auth.linkGoogleToMe(ctx, me(req), parse(googleLinkMeSchema, req.body).idToken));
  },
  requestEmailVerification: async (req: Request, res: Response) => {
    const r = await auth.requestEmailVerification(ctx, me(req));
    res.json({ ...r, expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },
  verifyEmail: async (req: Request, res: Response) => {
    res.json(await auth.verifyEmail(ctx, me(req), parse(emailVerifySchema, req.body).code));
  },
  requestPasswordCode: async (req: Request, res: Response) => {
    const r = await auth.requestPasswordCode(ctx, me(req));
    res.json({ ...r, expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },
  setPassword: async (req: Request, res: Response) => {
    res.json(await auth.setPassword(ctx, me(req), req.auth!.deviceId, parse(setPasswordSchema, req.body)));
  },
  requestEmailProofCode: async (req: Request, res: Response) => {
    const r = await auth.requestEmailProofCode(ctx, me(req));
    res.json({ ...r, expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },
  requestEmailChange: async (req: Request, res: Response) => {
    const { email, ...proof } = parse(emailChangeRequestSchema, req.body);
    const r = await auth.requestEmailChange(ctx, me(req), email, proof);
    res.json({ ...r, expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },
  confirmEmailChange: async (req: Request, res: Response) => {
    const b = parse(emailChangeSchema, req.body);
    res.json(await auth.confirmEmailChange(ctx, me(req), b.email, b.code));
  },
  changeUsername: async (req: Request, res: Response) => {
    res.json(await auth.changeUsername(ctx, me(req), parse(usernameSchema, req.body).username));
  },
  changeMobile: async (req: Request, res: Response) => {
    res.json(await auth.changeMobile(ctx, me(req), parse(mobileSchema, req.body).mobile));
  },

  completeProfile: async (req: Request, res: Response) => {
    res.json(await auth.completeProfile(ctx, me(req), parse(completeProfileSchema, req.body)));
  },

  /** Same response whether or not the account exists. */
  requestLoginOtp: async (req: Request, res: Response) => {
    const b = parse(otpRequestSchema, req.body);
    await auth.requestOtp(ctx, b.identifier, 'login', clientIp(req));
    res.json({ ok: true, message: auth.OTP_SENT_MESSAGE, expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },

  verifyLoginOtp: async (req: Request, res: Response) => {
    const b = parse(otpVerifySchema, req.body);
    res.json(await auth.loginWithOtp(ctx, b.identifier, b.code, b.device, clientIp(req)));
  },

  forgotPassword: async (req: Request, res: Response) => {
    const b = parse(otpRequestSchema, req.body);
    await auth.requestOtp(ctx, b.identifier, 'reset', clientIp(req));
    res.json({ ok: true, message: auth.OTP_SENT_MESSAGE, expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },

  verifyResetOtp: async (req: Request, res: Response) => {
    const b = parse(resetVerifySchema, req.body);
    res.json(await auth.verifyResetCode(ctx, b.identifier, b.code, clientIp(req)));
  },

  resetPassword: async (req: Request, res: Response) => {
    const b = parse(resetSchema, req.body);
    res.json(await auth.resetPassword(ctx, b.resetToken, b.newPassword, b.device, clientIp(req)));
  },

  refresh: async (req: Request, res: Response) => {
    const b = parse(refreshSchema, req.body);
    const { userId, ...tokens } = await rotateRefresh(ctx, b.refreshToken);
    res.json({ ...tokens, user: await getMe(ctx, userId) });
  },

  /** Revokes this device: by refresh token (preferred — works with an expired access token) or by the access token's device. */
  logout: async (req: Request, res: Response) => {
    const b = parse(logoutSchema, req.body ?? {});
    if (b.refreshToken) await revokeByRefreshToken(ctx, b.refreshToken);
    else if (req.auth) await revokeFamily(ctx, req.auth.deviceId);
    res.status(204).end();
  },

  logoutAll: async (req: Request, res: Response) => {
    await revokeAllForUser(ctx, me(req));
    ctx.realtime.disconnectUser(me(req));
    logger.security('logout_all', { userId: me(req) });
    res.status(204).end();
  },

  devices: async (req: Request, res: Response) => {
    const list = await listDevices(ctx, me(req));
    res.json({ devices: list.map((d) => ({ ...d, current: d.id === req.auth!.deviceId })) });
  },

  revokeDevice: async (req: Request, res: Response) => {
    const list = await listDevices(ctx, me(req));
    const id = String(req.params.deviceId);
    if (list.some((d) => d.id === id)) {
      await revokeFamily(ctx, id);
      logger.security('device_revoked', { userId: me(req), sessionId: id });
    }
    res.status(204).end();
  },
});
