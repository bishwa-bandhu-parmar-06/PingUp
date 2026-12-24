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
export interface CodeLoginPayload extends AuthPayload {
  /** the code confirmed the address for the first time, which removed a password set before that */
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
  /** the server has a passkey relying party set up */
  passkeysAvailable?: boolean;
  device: { id: string; name: string | null; platform: string | null; signedInAt: string | null; lastUsedAt: string | null };
}

/** Settings › Account › Two-step verification */
export type TwoStepStatus =
  | { enabled: false }
  | { enabled: true; recoveryEmail: string | null; recoveryEmailVerified: boolean; resetAvailableAt: string | null; lockedUntil: string | null; enabledAt: string };
/** What a sign-in answered with 403 two_step_required. */
export interface TwoStepChallenge { challengeToken: string; recoveryEmail: string | null; resetAvailableAt: string | null }
/** Proof it's me before a security change: the current password or an emailed `reauth` code. */
export interface Reauth { currentPassword?: string; code?: string }
export type ForgotPinResult =
  | { method: 'email'; email: string; sent: boolean; resetAvailableAt: string | null; waitAvailable?: boolean }
  | { method: 'wait'; resetAvailableAt: string }
  | { method: 'none' };
export interface PasskeyInfo { id: string; name: string; backedUp: boolean; createdAt: string; lastUsedAt: string | null }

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
    verifyLoginCode: async (identifier: string, code: string) =>
      (await api.adopt(await api.request<CodeLoginPayload>('/auth/otp/verify', { auth: false, body: { identifier, code, device } }))) as CodeLoginPayload,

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

    /* Two-step verification PIN */
    twoStepStatus: () => api.request<TwoStepStatus>('/auth/two-step'),
    requestReauthCode: () => api.request<CodeSent>('/auth/reauth/code', { method: 'POST', body: {} }),
    enableTwoStep: (pin: string, email: string | undefined, proof: Reauth) =>
      api.request<TwoStepStatus & { codeSent: boolean }>('/auth/two-step', { body: { pin, ...(email ? { email } : {}), ...proof } }),
    changeTwoStepPin: (currentPin: string, newPin: string) => api.request<TwoStepStatus>('/auth/two-step/pin', { method: 'PUT', body: { currentPin, newPin } }),
    disableTwoStep: (pin: string) => api.request<TwoStepStatus>('/auth/two-step/disable', { body: { pin } }),
    setRecoveryEmail: (pin: string, email: string | null, proof: Reauth = {}) =>
      api.request<TwoStepStatus & { codeSent: boolean }>('/auth/two-step/email', { method: 'PUT', body: { pin, email, ...proof } }),
    resendRecoveryCode: () => api.request<{ sent: boolean; alreadyVerified: boolean }>('/auth/two-step/email/code', { method: 'POST', body: {} }),
    verifyRecoveryEmail: (code: string) => api.request<TwoStepStatus>('/auth/two-step/email/verify', { body: { code } }),
    confirmTwoStepPin: (pin: string) => api.request<{ ok: true }>('/auth/two-step/confirm', { body: { pin } }),
    cancelPinReset: () => api.request<TwoStepStatus>('/auth/two-step/reset', { method: 'DELETE' }),
    /** sign-in step 2 (after 403 two_step_required): stores the session like any sign-in */
    /** newPassword: a password reset waiting on the PIN is applied only now */
    verifyTwoStep: async (challengeToken: string, pin: string, newPassword?: string) =>
      (await api.adopt(await api.request<GoogleAuthPayload>('/auth/two-step/verify', { auth: false, body: { challengeToken, pin, device, ...(newPassword ? { newPassword } : {}) } }))) as GoogleAuthPayload,
    forgotPin: (challengeToken: string, method?: 'email' | 'wait') =>
      api.request<ForgotPinResult>('/auth/two-step/forgot', { auth: false, body: { challengeToken, ...(method ? { method } : {}) } }),
    resetPin: async (challengeToken: string, code?: string, newPassword?: string) =>
      (await api.adopt(await api.request<GoogleAuthPayload>('/auth/two-step/reset', { auth: false, body: { challengeToken, ...(code ? { code } : {}), device, ...(newPassword ? { newPassword } : {}) } }))) as GoogleAuthPayload,

    /* Passkeys */
    passkeyConfig: () => api.request<{ enabled: boolean; rpId: string | null }>('/auth/passkeys/config', { auth: false }),
    passkeys: () => api.request<{ passkeys: PasskeyInfo[]; enabled: boolean }>('/auth/passkeys'),
    passkeyRegisterOptions: (proof: Reauth) => api.request<{ challengeId: string; options: Record<string, unknown> }>('/auth/passkeys/register/options', { method: 'POST', body: { ...proof } }),
    registerPasskey: (challengeId: string, credential: unknown, name?: string) =>
      api.request<{ passkey: PasskeyInfo }>('/auth/passkeys', { body: { challengeId, credential, ...(name ? { name } : {}) } }),
    renamePasskey: (id: string, name: string) => api.request<{ passkey: PasskeyInfo }>(`/auth/passkeys/${id}`, { method: 'PATCH', body: { name } }),
    deletePasskey: (id: string) => api.request<void>(`/auth/passkeys/${id}`, { method: 'DELETE' }),
    passkeyLoginOptions: () => api.request<{ challengeId: string; options: Record<string, unknown> }>('/auth/passkeys/login/options', { auth: false, method: 'POST', body: {} }),
    loginWithPasskey: async (challengeId: string, credential: unknown) =>
      (await api.adopt(await api.request<GoogleAuthPayload>('/auth/passkeys/login', { auth: false, body: { challengeId, credential, device } }))) as GoogleAuthPayload,

    logout: () => api.logout(),
    logoutEverywhere: async () => {
      await api.request('/auth/logout-all', { method: 'POST' });
      await api.endSession('logged_out');
    },
  };
}
