import { z } from 'zod';
import { email, otpCode, password } from './auth.js';
import { device } from './common.js';

export const pin = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit PIN');
const challengeToken = z.string().min(20).max(2048);

/** re-authentication for security changes: the current password or a `reauth` code (not both) */
const reauth = { currentPassword: z.string().min(1).max(128).optional(), code: otpCode.optional() };
const oneProof = (v: { currentPassword?: string; code?: string }) => !(v.currentPassword !== undefined && v.code !== undefined);
const PROOF_MSG = 'Send either the current password or the code';
export const reauthSchema = z.object(reauth).refine(oneProof, PROOF_MSG);

export const twoStepEnableSchema = z.object({ pin, email: email.optional(), ...reauth }).refine(oneProof, PROOF_MSG);
export const twoStepChangeSchema = z.object({ currentPin: pin, newPin: pin });
export const twoStepPinSchema = z.object({ pin });
export const twoStepEmailSchema = z.object({ pin, email: email.nullable(), ...reauth }).refine(oneProof, PROOF_MSG);
export const twoStepCodeSchema = z.object({ code: otpCode });
/** newPassword: a password reset waiting on the PIN sends the new password again */
export const twoStepVerifySchema = z.object({ challengeToken, pin, device, newPassword: password.optional() });
export const twoStepForgotSchema = z.object({ challengeToken, method: z.enum(['email', 'wait']).optional() });
export const twoStepResetSchema = z.object({ challengeToken, code: otpCode.optional(), device, newPassword: password.optional() });

/** WebAuthn JSON from Credential Manager: checked in depth by @simplewebauthn/server. */
const b64url = z.string().min(1).max(4096).regex(/^[A-Za-z0-9_-]+$/);
const credentialBase = { id: b64url, rawId: b64url, type: z.literal('public-key'), clientExtensionResults: z.record(z.string(), z.unknown()).default({}), authenticatorAttachment: z.enum(['platform', 'cross-platform']).nullish().transform((v) => v ?? undefined) };
export const passkeyRegisterSchema = z.object({
  challengeId: z.uuid(),
  name: z.string().trim().max(64).optional(),
  credential: z.object({
    ...credentialBase,
    response: z.object({
      clientDataJSON: b64url,
      attestationObject: z.string().min(1).max(16_384).regex(/^[A-Za-z0-9_-]+$/),
      transports: z.array(z.string().max(32)).max(8).optional(),
      publicKeyAlgorithm: z.number().int().optional(),
      publicKey: z.string().max(4096).optional(),
      authenticatorData: z.string().max(16_384).optional(),
    }),
  }),
});
export const passkeyLoginSchema = z.object({
  challengeId: z.uuid(),
  device,
  credential: z.object({
    ...credentialBase,
    response: z.object({ clientDataJSON: b64url, authenticatorData: b64url, signature: b64url, userHandle: b64url.nullish().transform((v) => v ?? undefined) }),
  }),
});
export const passkeyRenameSchema = z.object({ name: z.string().trim().min(1).max(64) });
