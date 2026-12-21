/**
 * The Double Ratchet (Signal specification: https://signal.org/docs/specifications/doubleratchet/).
 *
 *  - every message gets its own key (symmetric KDF chain) → forward secrecy
 *  - every reply turn mixes in a fresh X25519 exchange (DH ratchet) → break-in recovery
 *  - out-of-order messages: keys for skipped messages are cached (bounded) and used once
 *  - decryption works on a copy of the state, so a forged / corrupt message never damages the session
 *
 * State is plain JSON (base64 strings) so it can be sealed and stored on the phone.
 */
import { concat, fromB64, toB64, u32, type Bytes } from './bytes';
import { dh, dhKeyPair, kdf, mac, open, seal, type KeyPair } from './primitives';

export interface RatchetState {
  rk: string;
  dhs: { pub: string; priv: string };
  dhr?: string;
  cks?: string;
  ckr?: string;
  ns: number;
  nr: number;
  pn: number;
  /** [`${ratchetKey}:${n}`, messageKey] — oldest first */
  skipped: [string, string][];
  /** associated data: both identity keys */
  ad: string;
}
export interface Header { dh: string; pn: number; n: number }

/** Max keys skipped in one chain step / kept in total (stops a malicious sender exhausting memory). */
export const MAX_SKIP = 1000;
export const MAX_SKIPPED_TOTAL = 2000;

const ZERO = new Uint8Array(32);
const pairB64 = (p: KeyPair) => ({ pub: toB64(p.pub), priv: toB64(p.priv) });

function kdfRk(rk: Bytes, dhOut: Bytes): [Bytes, Bytes] {
  const out = kdf(dhOut, rk, 'PingUp-Ratchet-v1', 64);
  return [out.slice(0, 32), out.slice(32)];
}
function kdfCk(ck: Bytes): [Bytes, Bytes] {
  return [mac(ck, Uint8Array.of(2)), mac(ck, Uint8Array.of(1))]; // [next chain key, message key]
}
const headerBytes = (h: Header) => concat(fromB64(h.dh), u32(h.pn), u32(h.n));

/** Message key → AES-256-GCM key + IV (each message key is used exactly once). */
function messageCipher(mk: Bytes) {
  const out = kdf(mk, ZERO, 'PingUp-MessageKeys-v1', 44);
  return { key: out.slice(0, 32), iv: out.slice(32) };
}
export function encryptWithMessageKey(mk: Bytes, plaintext: Bytes, ad: Bytes): Bytes {
  const { key, iv } = messageCipher(mk);
  return seal(key, iv, plaintext, ad);
}
export function decryptWithMessageKey(mk: Bytes, ciphertext: Bytes, ad: Bytes): Bytes {
  const { key, iv } = messageCipher(mk);
  return open(key, iv, ciphertext, ad);
}

/** Alice (the initiator): she already knows Bob's signed pre-key, used as his first ratchet key. */
export function initAlice(sk: Bytes, bobRatchetPub: Bytes, ad: Bytes): RatchetState {
  const dhs = dhKeyPair();
  const [rk, cks] = kdfRk(sk, dh(dhs.priv, bobRatchetPub));
  return { rk: toB64(rk), dhs: pairB64(dhs), dhr: toB64(bobRatchetPub), cks: toB64(cks), ns: 0, nr: 0, pn: 0, skipped: [], ad: toB64(ad) };
}

/** Bob (the responder): his signed pre-key pair is his first ratchet key. */
export function initBob(sk: Bytes, bobRatchet: KeyPair, ad: Bytes): RatchetState {
  return { rk: toB64(sk), dhs: pairB64(bobRatchet), ns: 0, nr: 0, pn: 0, skipped: [], ad: toB64(ad) };
}

const clone = (s: RatchetState): RatchetState => ({ ...s, dhs: { ...s.dhs }, skipped: s.skipped.map(([k, v]) => [k, v]) });

export function ratchetEncrypt(state: RatchetState, plaintext: Bytes): { state: RatchetState; header: Header; ciphertext: Bytes } {
  if (!state.cks) throw new Error('no_sending_chain');
  const s = clone(state);
  const [ck, mk] = kdfCk(fromB64(s.cks!));
  s.cks = toB64(ck);
  const header: Header = { dh: s.dhs.pub, pn: s.pn, n: s.ns };
  s.ns += 1;
  const ciphertext = encryptWithMessageKey(mk, plaintext, concat(fromB64(s.ad), headerBytes(header)));
  return { state: s, header, ciphertext };
}

function skipUntil(s: RatchetState, until: number) {
  if (!s.ckr) return;
  if (until - s.nr > MAX_SKIP) throw new Error('too_many_skipped');
  let ck = fromB64(s.ckr);
  while (s.nr < until) {
    const [next, mk] = kdfCk(ck);
    s.skipped.push([`${s.dhr}:${s.nr}`, toB64(mk)]);
    ck = next;
    s.nr += 1;
  }
  s.ckr = toB64(ck);
  if (s.skipped.length > MAX_SKIPPED_TOTAL) s.skipped.splice(0, s.skipped.length - MAX_SKIPPED_TOTAL);
}

function dhRatchet(s: RatchetState, h: Header) {
  s.pn = s.ns;
  s.ns = 0;
  s.nr = 0;
  s.dhr = h.dh;
  const theirs = fromB64(h.dh);
  const [rk1, ckr] = kdfRk(fromB64(s.rk), dh(fromB64(s.dhs.priv), theirs));
  const next = dhKeyPair();
  const [rk2, cks] = kdfRk(rk1, dh(next.priv, theirs));
  s.rk = toB64(rk2);
  s.ckr = toB64(ckr);
  s.cks = toB64(cks);
  s.dhs = pairB64(next);
}

/** Returns the new state only if the message authenticated — callers persist it only then. */
export function ratchetDecrypt(state: RatchetState, header: Header, ciphertext: Bytes): { state: RatchetState; plaintext: Bytes } {
  const s = clone(state);
  const ad = concat(fromB64(s.ad), headerBytes(header));
  const id = `${header.dh}:${header.n}`;
  const i = s.skipped.findIndex(([k]) => k === id);
  if (i >= 0) {
    const plaintext = decryptWithMessageKey(fromB64(s.skipped[i][1]), ciphertext, ad);
    s.skipped.splice(i, 1);
    return { state: s, plaintext };
  }
  if (header.dh === s.dhr && header.n < s.nr) throw new Error('duplicate_message');
  if (header.dh !== s.dhr) {
    skipUntil(s, header.pn);
    dhRatchet(s, header);
  }
  skipUntil(s, header.n);
  const [ck, mk] = kdfCk(fromB64(s.ckr!));
  s.ckr = toB64(ck);
  s.nr += 1;
  const plaintext = decryptWithMessageKey(mk, ciphertext, ad);
  return { state: s, plaintext };
}

