import type { Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import * as account from '../services/account.service.js';
import * as reports from '../services/report.service.js';
import { recordConsent } from '../services/user.service.js';
import { parse } from '../validators/common.js';
import { consentSchema, deleteAccountSchema, reportSchema } from '../validators/compliance.js';

/** Account deletion, consent and abuse reports (Play policy, DPDP Act, IT Rules 2021). */
export const complianceController = (ctx: AppContext) => ({
  /** Emails a code that confirms deletion (needed by Google-only accounts, optional for others). */
  deletionCode: async (req: Request, res: Response) => {
    const sent = await account.requestDeletionCode(ctx, me(req));
    // sent:false = still inside the resend cooldown (the previous code stays valid)
    res.json({ ok: true, sent, expiresInMinutes: ctx.config.otp.ttlMinutes, resendAfterSeconds: ctx.config.otp.resendCooldownSeconds });
  },
  deleteMe: async (req: Request, res: Response) => {
    res.json(await account.deleteAccountWithProof(ctx, me(req), parse(deleteAccountSchema, req.body ?? {})));
  },
  consent: async (req: Request, res: Response) => {
    res.json(await recordConsent(ctx, me(req), parse(consentSchema, req.body).termsVersion));
  },
  report: async (req: Request, res: Response) => {
    res.status(201).json(await reports.createReport(ctx, me(req), parse(reportSchema, req.body)));
  },
  myReports: async (req: Request, res: Response) => {
    res.json({ reports: await reports.listMyReports(ctx, me(req)) });
  },
});
