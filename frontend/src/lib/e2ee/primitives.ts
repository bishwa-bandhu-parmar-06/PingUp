/**
 * The only cryptographic primitives PingUp uses — all from the audited, pure-JS @noble libraries
 * (no native bindings, so they run the same on Hermes and in Node tests):
 *   X25519 (DH) · Ed25519 (signatures) · HKDF-SHA256 · HMAC-SHA256 · SHA-256/512 · AES-256-GCM
 */
import { gcm } from '@noble/ciphers/aes.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { equal, randomBytes, utf8, type Bytes } from './bytes';

export interface KeyPair { pub: Bytes; priv: Bytes }

/** X25519 key pair (ratchet keys, signed / one-time pre-keys, X3DH ephemeral). */
export function dhKeyPair(): KeyPair {
  const priv = randomBytes(32);
  return { priv, pub: x25519.getPublicKey(priv) };
}

/** Ed25519 key pair (identity keys, sender-key signing keys). */
export function signingKeyPair(): KeyPair {
  const priv = randomBytes(32);
  return { priv, pub: ed25519.getPublicKey(priv) };
}

export const sign = (priv: Bytes, msg: Bytes): Bytes => ed25519.sign(msg, priv);
export function verify(pub: Bytes, msg: Bytes, sig: Bytes): boolean {
  try {
    return ed25519.verify(sig, msg, pub);
  } catch {
    return false;
  }
}

/** Identity keys are Ed25519; for X3DH they're used as X25519 via the birational map (as libsodium does). */
export const identityDhPriv = (edPriv: Bytes) => ed25519.utils.toMontgomerySecret(edPriv);
export const identityDhPub = (edPub: Bytes) => ed25519.utils.toMontgomery(edPub);

/** X25519; rejects the all-zero output a low-order point would produce. */
export function dh(priv: Bytes, pub: Bytes): Bytes {
  const s = x25519.getSharedSecret(priv, pub);
  if (equal(s, new Uint8Array(32))) throw new Error('weak_key');
  return s;
}

export const kdf = (ikm: Bytes, salt: Bytes, info: string, length: number): Bytes => hkdf(sha256, ikm, salt, utf8(info), length);
export const mac = (key: Bytes, data: Bytes): Bytes => hmac(sha256, key, data);
export const hash256 = (data: Bytes): Bytes => sha256(data);
export const hash512 = (data: Bytes): Bytes => sha512(data);

/** AES-256-GCM. `iv` must never repeat for a key: every caller derives a fresh key or iv per message. */
export function seal(key: Bytes, iv: Bytes, plaintext: Bytes, ad?: Bytes): Bytes {
  return gcm(key, iv, ad).encrypt(plaintext);
}
/** Throws on any tampering (wrong key, modified ciphertext, header or associated data). */
export function open(key: Bytes, iv: Bytes, ciphertext: Bytes, ad?: Bytes): Bytes {
  try {
    return gcm(key, iv, ad).decrypt(ciphertext);
  } catch {
    throw new Error('decrypt_failed');
  }
}
