import nodemailer from 'nodemailer';
import type { Config } from '../config/env.js';
import { logger } from '../utils/logger.js';

export interface MailMessage { to: string; subject: string; text: string; html: string }
export interface Mailer { readonly kind: string; send(msg: MailMessage): Promise<void> }

/** Development fallback: prints the email (including the OTP) to the server console. Refused in production. */
export class ConsoleMailer implements Mailer {
  readonly kind = 'console';
  async send(msg: MailMessage) {
    logger.info(`[dev mail] to=${msg.to} subject="${msg.subject}"\n${msg.text}`);
  }
}

/** Tests: keeps every email in memory. */
export class MemoryMailer implements Mailer {
  readonly kind = 'memory';
  readonly outbox: MailMessage[] = [];
  async send(msg: MailMessage) { this.outbox.push(msg); }
  /** Latest 6-digit code sent to `to` */
  lastCode(to: string): string | undefined {
    const m = [...this.outbox].reverse().find((x) => x.to === to);
    return m?.text.match(/\b(\d{6})\b/)?.[1];
  }
}

/** Gmail (App Password) or any SMTP server. */
export class SmtpMailer implements Mailer {
  readonly kind = 'smtp';
  private transport;
  constructor(private cfg: Config['mail']) {
    this.transport = nodemailer.createTransport({
      host: cfg.smtp.host,
      port: cfg.smtp.port,
      secure: cfg.smtp.port === 465,
      auth: { user: cfg.smtp.user, pass: cfg.smtp.pass },
      pool: true,
      maxConnections: 3,
    });
  }
  async send(msg: MailMessage) {
    await this.transport.sendMail({ from: this.cfg.from, ...msg });
  }
}

export function createMailer(config: Config): Mailer {
  switch (config.mail.provider) {
    case 'smtp': return new SmtpMailer(config.mail);
    default: return new ConsoleMailer();
  }
}

const PURPOSE_COPY = {
  login: { subject: 'Your PingUp login code', lead: 'Use this code to log in to PingUp.' },
  reset: { subject: 'Reset your PingUp password', lead: 'Use this code to reset your PingUp password. A reset signs out every device and removes the passkeys saved for your account; you can add them again afterwards.' },
  delete: { subject: 'Confirm deleting your PingUp account', lead: 'Use this code to permanently delete your PingUp account. If you didn’t ask for this, change your password.' },
  verify_email: { subject: 'Verify your PingUp email', lead: 'Use this code to confirm this is your email address.' },
  password: { subject: 'Your PingUp password code', lead: 'Use this code to set or change your PingUp password. If you didn’t ask for this, someone may be using your account — log out other devices.' },
  email_proof: { subject: 'Confirm it’s you to change your PingUp email', lead: 'Use this code to confirm you want to change the email of your PingUp account. If you didn’t ask for this, someone may be using your account. Don’t share this code, and log out other devices.' },
  change_email: { subject: 'Confirm your new PingUp email', lead: 'Use this code to make this your PingUp email address.' },
  two_step_email: { subject: 'Confirm your PingUp recovery email', lead: 'Use this code to make this the recovery email for your PingUp two-step verification PIN.' },
  reauth: { subject: 'Confirm it’s you on PingUp', lead: 'Use this code to confirm it’s you before changing a security setting of your PingUp account (two-step PIN, recovery email or passkeys). If you didn’t ask for this, someone may be using your account: log out other devices and change your password.' },
  two_step_reset: { subject: 'Reset your PingUp two-step PIN', lead: 'Use this code to turn off the two-step verification PIN of your PingUp account. If you didn’t ask for this, someone may know your password: change it now.' },
} as const;

export type TwoStepEvent = 'enabled' | 'pin_changed' | 'disabled' | 'lockout' | 'reset_requested' | 'reset_done' | 'passkey_added';
const TWO_STEP_COPY: Record<TwoStepEvent, { subject: string; body: string }> = {
  enabled: { subject: 'Two-step verification is on', body: 'Two-step verification was turned on for your PingUp account. From now on, signing in on a phone asks for your 6-digit PIN.' },
  pin_changed: { subject: 'Your PingUp two-step PIN was changed', body: 'The two-step verification PIN of your PingUp account was changed.' },
  disabled: { subject: 'Two-step verification was turned off', body: 'Two-step verification was turned off for your PingUp account.' },
  lockout: { subject: 'Too many wrong PINs on your PingUp account', body: 'Someone typed a wrong two-step verification PIN for your PingUp account too many times, so PIN entry is paused for a while. If it wasn’t you, someone may know your password or be able to read your email: change both.' },
  reset_requested: { subject: 'Someone asked to reset your PingUp two-step PIN', body: 'Someone signed in to your PingUp account and tapped "Forgot PIN". If nothing stops it, the PIN will be removed in 7 days. If this wasn’t you, open PingUp on your phone and go to Settings › Account › Two-step verification to cancel it, then change your password. Typing the right PIN anywhere also cancels it.' },
  passkey_added: { subject: 'A passkey was added to your PingUp account', body: 'A new passkey was added to your PingUp account, so it can now sign in with that passkey. If this wasn’t you, remove it in Settings › Account › Sign-in methods.' },
  reset_done: { subject: 'Your PingUp two-step PIN was removed', body: 'The two-step verification PIN of your PingUp account was removed after "Forgot PIN", and the account was signed in on a phone.' },
};

/** Two-step verification changes and lockouts (no link, no code). */
export function twoStepNotice(to: string, name: string, event: TwoStepEvent): MailMessage {
  const c = TWO_STEP_COPY[event];
  const tail = event === 'reset_requested' || event === 'lockout' || event === 'passkey_added' ? '' : event === 'enabled' ? '\n\nIf this wasn’t you, change your password now.' : '\n\nIf this wasn’t you, change your password and turn two-step verification back on in Settings › Account.';
  const text = `Hi ${name},\n\n${c.body}${tail}\n\n— PingUp`;
  return { to, subject: c.subject, text, html: `<p>${text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`).replace(/\n/g, '<br>')}</p>` };
}

/** Sent to the old address after the account's email was changed (no link, no code). */
export function emailChangedNotice(to: string, name: string, newMasked: string, contact?: string): MailMessage {
  const text = `Hi ${name},\n\nYour PingUp email was changed to ${newMasked}. If this was you, there's nothing to do.\n\nIf it wasn't you, log in with your username or mobile number and your password, then set a new password and change the email back. A "Forgot password" code won't help: it now goes to the new address.${contact ? ` If you can't log in, write to ${contact}.` : ''}\n\n— PingUp`;
  return { to, subject: 'Your PingUp email was changed', text, html: `<p>${text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`).replace(/\n/g, '<br>')}</p>` };
}

/** Sent when the first login by emailed code removed a password chosen before the email was proven (no link, no code). */
export function passwordRemovedNotice(to: string, name: string): MailMessage {
  const text = `Hi ${name},\n\nYou just logged in to PingUp with a code we emailed you. That was the first proof that this email is yours, and the account's password was chosen before it, so we removed that password and logged out other devices.\n\nYou can keep logging in with a code. To use a password too, set a new one in Settings › Account › Sign-in methods.\n\nIf you didn't just log in, someone may be reading your email: change your email account's password first, then log in to PingUp with a new code.\n\n— PingUp`;
  return { to, subject: 'Your PingUp password was removed', text, html: `<p>${text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`).replace(/\n/g, '<br>')}</p>` };
}

/** OTP email in the PingUp dark-maroon style. */
export function otpEmail(to: string, name: string, code: string, purpose: keyof typeof PURPOSE_COPY, ttlMinutes: number): MailMessage {
  const c = PURPOSE_COPY[purpose];
  const text = `Hi ${name},\n\n${c.lead}\n\n${code}\n\nIt expires in ${ttlMinutes} minutes. If you didn't ask for it, you can ignore this email — never share this code with anyone.\n\n— PingUp`;
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const html = `<!doctype html><html><body style="margin:0;background:#0F0F12;font-family:Inter,Segoe UI,Arial,sans-serif;color:#F2F2F5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" style="max-width:440px;background:#18181D;border:1px solid #26262E;border-radius:20px" cellpadding="0" cellspacing="0">
<tr><td style="padding:28px 28px 8px"><div style="font-family:Montserrat,Arial,sans-serif;font-weight:800;font-size:22px;color:#E0577F">PingUp</div></td></tr>
<tr><td style="padding:8px 28px;font-size:15px;line-height:22px">Hi ${esc(name)},<br>${c.lead}</td></tr>
<tr><td style="padding:16px 28px"><div style="font-size:34px;letter-spacing:10px;font-weight:700;background:#5C162B;border-radius:14px;padding:16px;text-align:center">${code}</div></td></tr>
<tr><td style="padding:8px 28px 28px;font-size:13px;line-height:19px;color:#9A9AA5">It expires in ${ttlMinutes} minutes. If you didn’t ask for it, ignore this email. Never share this code with anyone — PingUp will never ask for it.</td></tr>
</table></td></tr></table></body></html>`;
  return { to, subject: c.subject, text, html };
}
