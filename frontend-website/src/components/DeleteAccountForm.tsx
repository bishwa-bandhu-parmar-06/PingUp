'use client';

import { useState, type FormEvent } from 'react';

type Step =
  | { kind: 'email'; error?: string }
  | { kind: 'code'; email: string; error?: string }
  | { kind: 'done' }
  | { kind: 'offline'; email?: string };

interface Props {
  /** The PingUp API base URL; empty = not configured, show the email fallback. */
  apiUrl: string;
  /** Where deletion requests go by email when the API can't be reached. */
  fallbackEmail: string | null;
}

/**
 * Two-step account deletion against the existing backend's public flow (backend/src/web/accountDeletion.ts):
 *   POST {API}/account/delete/request  email → a 6-digit code is emailed (same reply whether or not the account exists)
 *   POST {API}/account/delete/confirm  email + code → the account is deleted
 * Bodies are form-encoded, which keeps them simple CORS requests (no preflight). The API answers with HTML,
 * so only the status code is used: 200 = ok, 4xx = the input was refused, 429 = rate limited.
 */
export function DeleteAccountForm({ apiUrl, fallbackEmail }: Props) {
  const [step, setStep] = useState<Step>(apiUrl ? { kind: 'email' } : { kind: 'offline' });
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  async function post(path: string, body: Record<string, string>) {
    return fetch(`${apiUrl}${path}`, {
      method: 'POST',
      body: new URLSearchParams(body),
      cache: 'no-store',
      credentials: 'omit',
    });
  }

  async function requestCode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get('email') ?? '').trim();
    setBusy(true);
    try {
      const res = await post('/account/delete/request', { email });
      if (res.ok) setStep({ kind: 'code', email });
      else if (res.status === 429) setStep({ kind: 'email', error: 'Too many attempts. Please wait a few minutes and try again.' });
      else setStep({ kind: 'email', error: 'Enter a valid email address.' });
    } catch {
      setStep({ kind: 'offline', email });
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (step.kind !== 'code') return;
    const code = String(new FormData(e.currentTarget).get('code') ?? '').trim();
    setBusy(true);
    try {
      const res = await post('/account/delete/confirm', { email: step.email, code });
      if (res.ok) setStep({ kind: 'done' });
      else if (res.status === 429) setStep({ ...step, error: 'Too many attempts. Please wait a few minutes and try again.' });
      else if (res.status >= 500) setStep({ ...step, error: 'Something went wrong on our side. Please try again.' });
      else setStep({ ...step, error: 'That code is wrong or has expired. Check the email, or start again for a new code.' });
    } catch {
      setStep({ kind: 'offline', email: step.email });
    } finally {
      setBusy(false);
    }
  }

  const input =
    'w-full rounded-xl border border-line-strong bg-bg px-4 py-3 text-base text-ink placeholder:text-ink-3 focus:border-accent-text focus:outline-none';
  const button =
    'inline-flex w-full items-center justify-center rounded-xl px-5 py-3.5 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60';

  if (step.kind === 'done') {
    return (
      <div role="status" className="rounded-2xl border border-line bg-surface p-6">
        <h3 className="font-display text-lg font-bold">Your PingUp account has been deleted</h3>
        <p className="mt-2 text-ink-2">
          Your profile, sign-ins, encryption keys and undelivered messages are gone. To remove chats from your phone,
          uninstall PingUp or clear its data.
        </p>
      </div>
    );
  }

  if (step.kind === 'offline') {
    const subject = 'Account deletion request';
    const body = `Please delete my PingUp account.\n\nAccount email: ${step.email ?? ''}\n\nI understand deletion is permanent.`;
    return (
      <div className="rounded-2xl border border-line bg-surface p-6">
        <h3 className="font-display text-lg font-bold">Request deletion by email</h3>
        <p className="mt-2 text-ink-2">
          {apiUrl
            ? "We couldn't reach the PingUp server just now."
            : 'Online deletion isn’t available on this site yet.'}{' '}
          Send us a request from the email address on your account and we’ll delete it and confirm by email. You can also
          delete your account instantly in the app (steps above).
        </p>
        {fallbackEmail ? (
          <a
            className={`${button} mt-5 bg-accent text-on-accent hover:bg-accent-hover`}
            href={`mailto:${fallbackEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}
          >
            Email {fallbackEmail}
          </a>
        ) : (
          <p className="mt-4 text-sm text-ink-3">The contact email will appear here once it is configured.</p>
        )}
        {apiUrl && (
          <button
            type="button"
            className={`${button} mt-3 border border-line-strong text-ink hover:bg-raised`}
            onClick={() => setStep({ kind: 'email' })}
          >
            Try online again
          </button>
        )}
      </div>
    );
  }

  if (step.kind === 'email') {
    return (
      <form onSubmit={requestCode} className="rounded-2xl border border-line bg-surface p-6" noValidate={false}>
        <label htmlFor="del-email" className="mb-2 block font-semibold">
          Account email
        </label>
        <input
          id="del-email"
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="email"
          placeholder="you@example.com"
          className={input}
          aria-describedby={step.error ? 'del-email-error' : 'del-email-help'}
          aria-invalid={step.error ? true : undefined}
        />
        {step.error ? (
          <p id="del-email-error" role="alert" className="mt-2 text-sm font-medium text-danger">
            {step.error}
          </p>
        ) : (
          <p id="del-email-help" className="mt-2 text-sm text-ink-3">
            We’ll email a 6-digit code to confirm it’s you.
          </p>
        )}
        <button type="submit" disabled={busy} className={`${button} mt-5 bg-accent text-on-accent hover:bg-accent-hover`}>
          {busy ? 'Sending…' : 'Email me a confirmation code'}
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={confirmDelete} className="rounded-2xl border border-line bg-surface p-6">
      <p className="text-ink-2">
        If a PingUp account uses <strong className="text-ink">{step.email}</strong>, we’ve emailed it a 6-digit code.
      </p>
      <label htmlFor="del-code" className="mt-5 mb-2 block font-semibold">
        6-digit code
      </label>
      <input
        id="del-code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        required
        className={`${input} tracking-[0.4em]`}
        aria-describedby={step.error ? 'del-code-error' : undefined}
        aria-invalid={step.error ? true : undefined}
      />
      {step.error && (
        <p id="del-code-error" role="alert" className="mt-2 text-sm font-medium text-danger">
          {step.error}
        </p>
      )}
      <label className="mt-5 flex items-start gap-3 text-sm text-ink-2">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-0.5 size-4 accent-[var(--accent)]"
        />
        I understand this permanently deletes my account and can’t be undone.
      </label>
      <button
        type="submit"
        disabled={busy || !confirmed}
        className={`${button} mt-5 bg-accent text-on-accent hover:bg-accent-hover`}
      >
        {busy ? 'Deleting…' : 'Permanently delete my account'}
      </button>
      <button
        type="button"
        className="mt-3 w-full text-center text-sm text-ink-3 underline underline-offset-2 hover:text-ink"
        onClick={() => setStep({ kind: 'email' })}
      >
        Use a different email
      </button>
    </form>
  );
}
