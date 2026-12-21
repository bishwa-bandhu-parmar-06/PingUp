/**
 * X3DH ("Extended Triple Diffie-Hellman") key agreement, following the Signal specification:
 * https://signal.org/docs/specifications/x3dh/
 *
 *   DH1 = DH(IK_A, SPK_B)  DH2 = DH(EK_A, IK_B)  DH3 = DH(EK_A, SPK_B)  [DH4 = DH(EK_A, OPK_B)]
 *   SK  = HKDF(0xFF*32 ‖ DH1 ‖ DH2 ‖ DH3 [‖ DH4])          AD = IK_A ‖ IK_B
 */
import { concat, fromB64, randomBytes, toB64, type Bytes } from './bytes';
import { dh, dhKeyPair, identityDhPriv, identityDhPub, kdf, sign, signingKeyPair, verify, type KeyPair } from './primitives';

export interface IdentityKeyPair extends KeyPair { registrationId: number }
export interface SignedPreKey { keyId: number; pair: KeyPair; signature: Bytes; createdAt: number }
export interface OneTimePreKey { keyId: number; pair: KeyPair }

/** A user's public bundle as the server hands it out (base64 strings on the wire). */
export interface PreKeyBundle {
  userId: string;
  registrationId: number;
  identityKey: string;
  signedPreKey: { keyId: number; publicKey: string; signature: string };
  oneTimePreKey?: { keyId: number; publicKey: string } | null;
}

/** What the first (pre-key) messages carry so the receiver can run X3DH too. */
export interface PreKeyHeader { ik: string; ek: string; spk: number; opk?: number; reg: number }

const INFO = 'PingUp-X3DH-v1';
const F = new Uint8Array(32).fill(0xff);
const SALT = new Uint8Array(32);

export function generateIdentity(): IdentityKeyPair {
  const pair = signingKeyPair();
  const r = randomBytes(2);
  return { ...pair, registrationId: (((r[0] << 8) | r[1]) % 16380) + 1 };
}

export function generateSignedPreKey(identity: KeyPair, keyId: number, now = Date.now()): SignedPreKey {
  const pair = dhKeyPair();
  return { keyId, pair, signature: sign(identity.priv, pair.pub), createdAt: now };
}

export function generateOneTimePreKeys(startId: number, count: number): OneTimePreKey[] {
  return Array.from({ length: count }, (_, i) => ({ keyId: startId + i, pair: dhKeyPair() }));
}

/** The public half of my keys, for POST /keys/bundle. */
export function publicBundle(identity: IdentityKeyPair, spk: SignedPreKey, otks: OneTimePreKey[]) {
  return {
    registrationId: identity.registrationId,
    identityKey: toB64(identity.pub),
    signedPreKey: { keyId: spk.keyId, publicKey: toB64(spk.pair.pub), signature: toB64(spk.signature) },
    oneTimePreKeys: otks.map((k) => ({ keyId: k.keyId, publicKey: toB64(k.pair.pub) })),
  };
}

/** Alice starts a session from Bob's bundle. Throws if the signed pre-key's signature is bad. */
export function initiate(me: IdentityKeyPair, bundle: PreKeyBundle) {
  const ikB = fromB64(bundle.identityKey);
  const spkB = fromB64(bundle.signedPreKey.publicKey);
  if (!verify(ikB, spkB, fromB64(bundle.signedPreKey.signature))) throw new Error('bad_signed_prekey');
  const ek = dhKeyPair();
  const parts = [dh(identityDhPriv(me.priv), spkB), dh(ek.priv, identityDhPub(ikB)), dh(ek.priv, spkB)];
  if (bundle.oneTimePreKey) parts.push(dh(ek.priv, fromB64(bundle.oneTimePreKey.publicKey)));
  const sk = kdf(concat(F, ...parts), SALT, INFO, 32);
  const header: PreKeyHeader = {
    ik: toB64(me.pub), ek: toB64(ek.pub), spk: bundle.signedPreKey.keyId, opk: bundle.oneTimePreKey?.keyId, reg: me.registrationId,
  };
  return { sk, ad: concat(me.pub, ikB), theirRatchetKey: spkB, header };
}

/** Bob answers Alice's first message with his private pre-keys. */
export function respond(me: IdentityKeyPair, spk: KeyPair, otk: KeyPair | undefined, h: PreKeyHeader) {
  const ikA = fromB64(h.ik);
  const ekA = fromB64(h.ek);
  const parts = [dh(spk.priv, identityDhPub(ikA)), dh(identityDhPriv(me.priv), ekA), dh(spk.priv, ekA)];
  if (h.opk !== undefined) {
    if (!otk) throw new Error('missing_one_time_prekey');
    parts.push(dh(otk.priv, ekA));
  }
  const sk = kdf(concat(F, ...parts), SALT, INFO, 32);
  return { sk, ad: concat(ikA, me.pub) };
}
