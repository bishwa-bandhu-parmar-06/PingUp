import express, { Router, type Request, type Response } from 'express';
import type { AppContext } from '../context.js';
import type { Limiters } from '../middleware/rateLimit.js';
import { deleteAccountByEmailCode } from '../services/account.service.js';
import { requestOtp } from '../services/auth.service.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { webDeleteConfirmSchema, webDeleteRequestSchema } from '../validators/compliance.js';

/**
 * Public account-deletion page — the "web link" Google Play's account deletion policy requires
 * (https://<api-host>/account/delete). No JavaScript, no cookies: plain forms, so it works in any
 * browser and under helmet's default Content-Security-Policy.
 *   1. enter the account email → a 6-digit code is emailed (same response whether or not it exists)
 *   2. enter the code → the account is deleted exactly like Settings › Account › Delete my account
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} · PingUp</title>
<style>
body{margin:0;background:#0F0F12;color:#F2F2F5;font:15px/1.55 Inter,Segoe UI,Arial,sans-serif}
main{max-width:520px;margin:0 auto;padding:32px 20px}
h1{font:800 24px Montserrat,Arial,sans-serif;color:#E0577F;margin:0 0 4px}
h2{font-size:18px;margin:24px 0 8px}
.card{background:#18181D;border:1px solid #26262E;border-radius:18px;padding:20px;margin-top:18px}
label{display:block;font-weight:600;margin-bottom:6px}
input{width:100%;box-sizing:border-box;padding:12px 14px;border-radius:12px;border:1px solid #33333D;background:#0F0F12;color:#F2F2F5;font-size:16px}
button{margin-top:14px;width:100%;padding:13px;border:0;border-radius:12px;background:#C2264F;color:#fff;font-weight:700;font-size:15px;cursor:pointer}
.muted{color:#9A9AA5;font-size:13px} .err{color:#FB7185;font-weight:600} ul{padding-left:20px} a{color:#E0577F}
</style></head><body><main><h1>PingUp</h1><div class="muted">Delete your account</div>${body}</main></body></html>`;
}

const WHAT = `<div class="card"><h2>What gets deleted</h2><ul>
<li>Your profile: name, username, email, mobile number, profile photo and About</li>
<li>Your password, Google sign-in link and every signed-in device</li>
<li>Your public encryption keys and any encrypted messages or files still waiting for delivery</li>
<li>Your status updates, call history, blocked list and settings</li></ul>
<h2>What we can't delete</h2><ul>
<li>Messages you already sent are stored only on the recipients' phones (end-to-end encrypted — we never had a readable copy)</li>
<li>Chats on your own phone: uninstall PingUp or clear its data to remove them</li>
<li>Abuse reports involving your account are kept, without your profile, for up to 180 days where the law requires</li></ul>
<p class="muted">Deletion is immediate and permanent. You can also delete your account in the app: Settings › Account › Delete my account.</p></div>`;

function form(action: string, fields: string, button: string, error?: string) {
  return `<form class="card" method="post" action="${action}">${error ? `<p class="err">${esc(error)}</p>` : ''}${fields}<button type="submit">${esc(button)}</button></form>`;
}

const emailField = (v = '') => `<label for="email">Account email</label><input id="email" name="email" type="email" autocomplete="email" required maxlength="254" value="${esc(v)}">`;

export function accountDeletionRouter(ctx: AppContext, limit: Limiters) {
  const r = Router();
  const urlencoded = express.urlencoded({ extended: false, limit: '4kb' });
  const send = (res: Response, status: number, title: string, body: string) => {
    res.status(status).setHeader('Cache-Control', 'no-store').type('html').send(page(title, body));
  };

  r.get('/', (_req, res) => send(res, 200, 'Delete your account', WHAT + form('/account/delete/request', emailField(), 'Email me a confirmation code')));

  r.post('/request', limit.otpSend, urlencoded, async (req: Request, res: Response) => {
    const parsed = webDeleteRequestSchema.safeParse(req.body);
    if (!parsed.success) return send(res, 400, 'Delete your account', WHAT + form('/account/delete/request', emailField(String(req.body?.email ?? '')), 'Email me a confirmation code', 'Enter a valid email address'));
    // identical response whether or not an account exists (no account enumeration)
    await requestOtp(ctx, parsed.data.email, 'delete').catch((e: unknown) => logger.warn('web delete: code request failed', { err: (e as Error).message }));
    send(res, 200, 'Check your email', `<div class="card"><p>If a PingUp account uses <b>${esc(parsed.data.email)}</b>, we've emailed it a 6-digit code. It expires in ${ctx.config.otp.ttlMinutes} minutes.</p></div>` +
      form('/account/delete/confirm', `<input type="hidden" name="email" value="${esc(parsed.data.email)}"><label for="code">6-digit code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>`, 'Permanently delete my account'));
  });

  r.post('/confirm', limit.otpVerify, urlencoded, async (req: Request, res: Response) => {
    const parsed = webDeleteConfirmSchema.safeParse(req.body);
    const retry = (msg: string, status = 400) =>
      send(res, status, 'Delete your account', form('/account/delete/confirm', `<input type="hidden" name="email" value="${esc(String(req.body?.email ?? ''))}"><label for="code">6-digit code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>`, 'Permanently delete my account', msg) +
        `<p class="muted"><a href="/account/delete">Start again</a></p>`);
    if (!parsed.success) return retry('Enter the 6-digit code from the email');
    try {
      await deleteAccountByEmailCode(ctx, parsed.data.email, parsed.data.code);
      send(res, 200, 'Account deleted', `<div class="card"><h2>Your PingUp account has been deleted</h2><p>Your profile, sign-ins, keys and pending messages are gone. To remove chats from your phone, uninstall PingUp or clear its data.</p></div>`);
    } catch (e) {
      if (e instanceof AppError && e.status < 500) return retry(e.message, e.status);
      logger.error('web delete failed', { err: (e as Error).message });
      retry('Something went wrong on our side — please try again', 500);
    }
  });
  return r;
}
