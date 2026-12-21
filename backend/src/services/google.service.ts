import { OAuth2Client } from 'google-auth-library';
import type { Config } from '../config/env.js';
import { unauthorized } from '../utils/errors.js';

/** What we keep from a verified Google ID token. */
export interface GoogleIdentity {
  /** stable Google account id */
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  picture?: string;
}

export interface GoogleVerifier {
  verify(idToken: string): Promise<GoogleIdentity>;
}

/**
 * Verifies Google ID tokens server-side (signature via Google's public keys, issuer, expiry and that
 * the audience is one of OUR client ids — web / Android / iOS, from GOOGLE_CLIENT_ID).
 * Returns undefined when Google sign-in isn't configured (the endpoint then answers 503).
 * Tests inject their own verifier through startServer({ google }) — there is no bypass in the server.
 */
export function createGoogleVerifier(config: Config): GoogleVerifier | undefined {
  const audience = config.google?.clientIds;
  if (!audience?.length) return undefined;
  const client = new OAuth2Client();
  return {
    async verify(idToken) {
      let payload;
      try {
        const ticket = await client.verifyIdToken({ idToken, audience });
        payload = ticket.getPayload();
      } catch {
        throw unauthorized('invalid_google_token', 'Google sign-in failed — please try again');
      }
      if (!payload?.sub || !payload.email) throw unauthorized('invalid_google_token', 'Google sign-in failed — please try again');
      return { sub: payload.sub, email: payload.email, emailVerified: payload.email_verified === true, name: payload.name, picture: payload.picture };
    },
  };
}
