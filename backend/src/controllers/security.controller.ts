import type { Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import { clientIp } from '../middleware/rateLimit.js';
import { requestReauthCode } from '../services/auth.service.js';
import * as passkey from '../services/passkey.service.js';
import * as twoStep from '../services/twoStep.service.js';
import { parse, uuid } from '../validators/common.js';
import {
  passkeyLoginSchema, passkeyRegisterSchema, passkeyRenameSchema, reauthSchema, twoStepChangeSchema, twoStepCodeSchema, twoStepEmailSchema, twoStepEnableSchema,
  twoStepForgotSchema, twoStepPinSchema, twoStepResetSchema, twoStepVerifySchema,
} from '../validators/security.js';

/** Two-step verification PIN and passkeys. */
export const securityController = (ctx: AppContext) => ({
  twoStepStatus: async (req: Request, res: Response) => { res.json(await twoStep.twoStepStatus(ctx, me(req))); },
  twoStepEnable: async (req: Request, res: Response) => { res.json(await twoStep.enableTwoStep(ctx, me(req), parse(twoStepEnableSchema, req.body))); },
  twoStepChange: async (req: Request, res: Response) => {
    const b = parse(twoStepChangeSchema, req.body);
    res.json(await twoStep.changePin(ctx, me(req), b.currentPin, b.newPin));
  },
  twoStepDisable: async (req: Request, res: Response) => { res.json(await twoStep.disableTwoStep(ctx, me(req), parse(twoStepPinSchema, req.body).pin)); },
  twoStepEmail: async (req: Request, res: Response) => {
    const b = parse(twoStepEmailSchema, req.body);
    res.json(await twoStep.setRecoveryEmail(ctx, me(req), b.pin, b.email, b));
  },
  twoStepEmailResend: async (req: Request, res: Response) => { res.json(await twoStep.resendRecoveryCode(ctx, me(req))); },
  twoStepEmailVerify: async (req: Request, res: Response) => { res.json(await twoStep.verifyRecoveryEmail(ctx, me(req), parse(twoStepCodeSchema, req.body).code)); },
  twoStepConfirm: async (req: Request, res: Response) => { res.json(await twoStep.confirmPin(ctx, me(req), parse(twoStepPinSchema, req.body).pin)); },
  twoStepCancelReset: async (req: Request, res: Response) => { res.json(await twoStep.cancelPinReset(ctx, me(req))); },
  /* signed out, with the challenge token from a 403 two_step_required */
  twoStepVerify: async (req: Request, res: Response) => {
    const b = parse(twoStepVerifySchema, req.body);
    res.json(await twoStep.verifySignInPin(ctx, b.challengeToken, b.pin, b.device, { newPassword: b.newPassword, ip: clientIp(req) }));
  },
  twoStepForgot: async (req: Request, res: Response) => {
    const b = parse(twoStepForgotSchema, req.body);
    res.json(await twoStep.forgotPin(ctx, b.challengeToken, b.method));
  },
  twoStepReset: async (req: Request, res: Response) => {
    const b = parse(twoStepResetSchema, req.body);
    res.json(await twoStep.resetPin(ctx, b.challengeToken, b.code, b.device, { newPassword: b.newPassword, ip: clientIp(req) }));
  },

  passkeyConfig: (_req: Request, res: Response) => { res.json(passkey.passkeyConfig(ctx)); },
  passkeyList: async (req: Request, res: Response) => { res.json(await passkey.listPasskeys(ctx, me(req))); },
  passkeyRegisterOptions: async (req: Request, res: Response) => { res.json(await passkey.registrationOptions(ctx, me(req), parse(reauthSchema, req.body ?? {}))); },
  /** a code to the account's own email, for re-authentication (two-step, passkeys) */
  reauthCode: async (req: Request, res: Response) => {
    res.json({ ...(await requestReauthCode(ctx, me(req))), expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },
  passkeyRegister: async (req: Request, res: Response) => { res.status(201).json(await passkey.registerPasskey(ctx, me(req), parse(passkeyRegisterSchema, req.body))); },
  passkeyRename: async (req: Request, res: Response) => {
    res.json(await passkey.renamePasskey(ctx, me(req), parse(uuid, req.params.id), parse(passkeyRenameSchema, req.body).name));
  },
  passkeyDelete: async (req: Request, res: Response) => {
    await passkey.deletePasskey(ctx, me(req), parse(uuid, req.params.id));
    res.status(204).end();
  },
  passkeyLoginOptions: async (_req: Request, res: Response) => { res.json(await passkey.loginOptions(ctx)); },
  passkeyLogin: async (req: Request, res: Response) => { res.json(await passkey.loginWithPasskey(ctx, parse(passkeyLoginSchema, req.body))); },
});
