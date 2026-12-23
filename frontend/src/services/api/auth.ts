import type { MatchedUser } from '@/lib/contactSync';
import type { ApiClient, ApiUser, AuthPayload } from './client';

export interface SignupInput {
  name: string; username: string; email: string; mobile: string; password: string;
  /** DPDP consent: the Terms / Privacy Policy version shown, and the 18+ confirmation */
  consent: { termsVersion: string; ageConfirmed: true };
}
export interface SignupPayload extends AuthPayload {
  /** a 6-digit code was emailed to confirm the address (POST /auth/email/verify) */
  emailVerificationSent?: boolean;
}
export interface GoogleAuthPayload extends AuthPayload {
  needsMobileSetup: boolean;
  isNewUser: boolean;
  /** linking by emailed code removed the password that whoever claimed the address had set */
  passwordRemoved?: boolean;
}

export interface OtpSent { ok: true; message: string; expiresInMinutes: number; resendAfterSeconds: number }
export interface CodeSent { sent: boolean; alreadyVerified?: boolean; expiresInMinutes: number; resendAfterSeconds: number }

/** Settings › Account › Sign-in methods */
export interface SignInMethods {
  name: string;
  username: string;
  email: string;
  emailVerified: boolean;
  mobile: string | null;
  hasPassword: boolean;
  googleLinked: boolean;
  singleDevice: boolean;
  device: { id: string; name: string | null; platform: string | null; signedInAt: string | null; lastUsedAt: string | null };
}

/** Auth endpoints. Every successful sign-in stores the session (refresh token → secure store). Identifier =
 *  username, email or mobile number. OTP codes are only ever sent by **email**. */
export function authApi(api: ApiClient, device?: { name?: string; platform?: 'ios' | 'android' | 'web' | 'other' }) {
  return {
    signup: async (input: SignupInput) => (await api.adopt(await api.request<SignupPayload>('/auth/signup', { auth: false, body: { ...input, device } }))) as SignupPayload,
    login: async (identifier: string, password: string) => api.adopt(await api.request<AuthPayload>('/auth/login', { auth: false, body: { identifier, password, device } })),
    availability: (q: { username?: string; email?: string; mobile?: string }) =>
      api.request<{ username?: boolean; email?: boolean; mobile?: boolean }>('/auth/availability', { auth: false, query: q }),

    /** "Login with Email OTP" */
    requestLoginCode: (identifier: string) => api.request<OtpSent>('/auth/otp/request', { auth: false, body: { identifier } }),
    verifyLoginCode: async (identifier: string, code: string) => api.adopt(await api.request<AuthPayload>('/auth/otp/verify', { auth: false, body: { identifier, code, device } })),

    /** Forgot password: email code → short-lived reset token → new password (signs you in) */
    requestResetCode: (identifier: string) => api.request<OtpSent>('/auth/password/forgot', { auth: false, body: { identifier } }),
    verifyResetCode: (identifier: string, code: string) => api.request<{ resetToken: string; expiresIn: number }>('/auth/password/verify', { auth: false, body: { identifier, code } }),
    resetPassword: async (resetToken: string, newPassword: string) =>
      api.adopt(await api.request<AuthPayload>('/auth/password/reset', { auth: false, body: { resetToken, newPassword, device } })),

    /** "Continue with Google": the Google ID token is verified by the server, which returns a normal persistent session */
    google: async (idToken: string) =>
      (await api.adopt(await api.request<GoogleAuthPayload>('/auth/google', { auth: false, body: { idToken, device } }))) as GoogleAuthPayload,
    /** google_link_requires_verification → email a login code to the Google address (step 1 of linking by code) */
    requestGoogleLinkCode: (idToken: string) => api.request<OtpSent>('/auth/google/link/code', { auth: false, body: { idToken } }),
    /** …then prove the existing account with its password OR that code, and Google is linked */
    linkGoogle: async (idToken: string, proof: { password: string } | { code: string }) =>
      (await api.adopt(await api.request<GoogleAuthPayload>('/auth/google/link', { auth: false, body: { idToken, ...proof, device } }))) as GoogleAuthPayload,
    /** One-time after Google sign-in: mobile number (no SMS) and optionally a different username */
    completeProfile: (mobile: string, username?: string) =>
      api.request<{ user: ApiUser; needsMobileSetup: boolean }>('/auth/complete-profile', { body: { mobile, ...(username ? { username } : {}) } }),
    /** Hashed contact discovery: up to 500 sha256(E.164) hashes → the PingUp users among them */
    syncContacts: async (hashes: string[]) => (await api.request<{ matches: MatchedUser[] }>('/contacts/sync', { body: { hashes } })).matches,

    /* Settings › Account › Sign-in methods */
    methods: () => api.request<SignInMethods>('/auth/methods'),
    requestEmailVerification: () => api.request<CodeSent>('/auth/email/verify/request', { method: 'POST', body: {} }),
    verifyEmail: (code: string) => api.request<{ user: ApiUser }>('/auth/email/verify', { body: { code } }),
    requestPasswordCode: () => api.request<CodeSent>('/auth/password/code', { method: 'POST', body: {} }),
    setPassword: (newPassword: string, proof: { currentPassword: string } | { code: string }) =>
      api.request<{ user: ApiUser }>('/auth/password/set', { body: { newPassword, ...proof } }),
    /** change email without the password: first a code to the CURRENT address… */
    requestEmailProofCode: () => api.request<CodeSent>('/auth/email/change/code', { method: 'POST', body: {} }),
    /** …then, with the password or that code, one goes to the NEW address… */
    requestEmailChange: (email: string, proof: { currentPassword: string } | { currentCode: string }) =>
      api.request<{ sent: boolean; email: string; expiresInMinutes: number; resendAfterSeconds: number }>('/auth/email/change/request', { body: { email, ...proof } }),
    /** …and that code + the same address makes it the account's (verified) email */
    confirmEmailChange: (email: string, code: string) => api.request<{ user: ApiUser }>('/auth/email/change', { body: { email, code } }),
    changeUsername: (username: string) => api.request<{ user: ApiUser }>('/auth/username', { method: 'PUT', body: { username } }),
    changeMobile: (mobile: string) => api.request<{ user: ApiUser }>('/auth/mobile', { method: 'PUT', body: { mobile } }),
    changeName: (name: string) => api.request<ApiUser>('/users/me', { method: 'PATCH', body: { name } }),
    linkGoogleToMe: (idToken: string) => api.request<{ user: ApiUser }>('/auth/methods/google', { body: { idToken } }),

    logout: () => api.logout(),
    logoutEverywhere: async () => {
      await api.request('/auth/logout-all', { method: 'POST' });
      await api.endSession('logged_out');
    },
  };
}
