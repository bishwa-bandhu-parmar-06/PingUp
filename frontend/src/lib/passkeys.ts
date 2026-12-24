/** Passkeys on this phone (Android Credential Manager via modules/pingup-passkey). */
import { requireOptionalNativeModule } from 'expo';
import { withSystemUi } from '@/lib/appLock';
import { auth } from '@/services/api';
import type { Reauth } from '@/services/api/auth';

interface PasskeyNative { isSupported(): boolean; create(requestJson: string): Promise<string>; get(requestJson: string): Promise<string> }
const native = requireOptionalNativeModule<PasskeyNative>('PingUpPasskey');

/** This build has the module and the phone runs Android 9+. */
export const passkeysSupported = () => !!native && native.isSupported();

let serverOn: boolean | null = null;
/** The server has a passkey relying party (cached per launch; false when unreachable). */
export async function passkeysEnabled(): Promise<boolean> {
  if (!passkeysSupported()) return false;
  if (serverOn !== null) return serverOn;
  try {
    serverOn = (await auth.passkeyConfig()).enabled;
  } catch {
    return false;
  }
  return serverOn;
}

/** 'cancelled' = the person closed the sheet: say nothing. */
export const passkeyErrorCode = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');
export const isPasskeyCancel = (e: unknown) => passkeyErrorCode(e) === 'CANCELLED';

/** Creates a passkey for the signed-in account and saves its public key on the server. */
export async function createPasskey(proof: Reauth, name?: string) {
  if (!native) throw new Error('passkeys_unsupported');
  const { challengeId, options } = await auth.passkeyRegisterOptions(proof);
  const json = await withSystemUi(() => native.create(JSON.stringify(options)));
  return auth.registerPasskey(challengeId, JSON.parse(json), name);
}

/** Sign in with a passkey saved for PingUp (the server may still ask for the two-step PIN). */
export async function signInWithPasskey() {
  if (!native) throw new Error('passkeys_unsupported');
  const { challengeId, options } = await auth.passkeyLoginOptions();
  const json = await withSystemUi(() => native.get(JSON.stringify(options)));
  return auth.loginWithPasskey(challengeId, JSON.parse(json));
}
