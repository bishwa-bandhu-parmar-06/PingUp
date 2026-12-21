/**
 * "Continue with Google" found an existing PingUp account whose email was never verified, so the server
 * refused to auto-link it (anti-takeover). The Google ID token waits here, in memory only (never in a
 * URL or on disk), while the Link screen asks for the account's password or an emailed code.
 */
export interface PendingGoogleLink {
  idToken: string;
  /** masked, e.g. a•••••@gmail.com */
  email: string;
  /** the existing account has a password (else only the emailed code can prove it) */
  hasPassword: boolean;
}

let pending: PendingGoogleLink | null = null;

export const setPendingGoogleLink = (p: PendingGoogleLink | null) => { pending = p; };
export const getPendingGoogleLink = () => pending;
export const clearPendingGoogleLink = () => { pending = null; };

/** Reads the 409 google_link_requires_verification details into a pending link (null = some other error). */
export function pendingFromError(idToken: string, e: { code?: string; details?: Record<string, unknown> }): PendingGoogleLink | null {
  if (e.code !== 'google_link_requires_verification') return null;
  return { idToken, email: typeof e.details?.email === 'string' ? e.details.email : 'your email', hasPassword: e.details?.hasPassword === true };
}
