/**
 * Group messages — the Sender Keys pattern (as used by Signal and WhatsApp groups):
 *  - each member has their own sender key per group: a symmetric chain key + an Ed25519 signing key
 *  - it's handed to every current member once, inside the normal pairwise (Double Ratchet) sessions
 *  - a group message is then encrypted once and every member can read it; the signature proves which
 *    member sent it (a member can't forge another member's messages)
 *  - when someone leaves or is removed, everyone rotates to a fresh sender key that the removed
 *    member never receives → they can't read anything sent after that
 */
import { concat, fromB64, randomBytes, toB64, utf8, type Bytes } from './bytes';
import { mac, sign, signingKeyPair, verify } from './primitives';
import { decryptWithMessageKey, encryptWithMessageKey } from './ratchet';

export interface SenderKeyState {
  keyId: number;
  chainKey: string;
  iteration: number;
  signingPub: string;
  /** only on my own sender key */
  signingPriv?: string;
  /** receiver side: message keys for skipped iterations [iteration, key] */
  skipped: [number, string][];
}
/** What other members get (pairwise-encrypted) so they can read my group messages. */
export interface SenderKeyDistribution { groupId: string; keyId: number; iteration: number; chainKey: string; signingPub: string }
export interface GroupCiphertext { kid: number; it: number; ct: string; sig: string }

const MAX_FORWARD = 2000;
const MAX_SKIPPED = 500;

export function createSenderKey(): SenderKeyState {
  const signing = signingKeyPair();
  const r = randomBytes(4);
  return {
    keyId: ((r[0] << 23) | (r[1] << 15) | (r[2] << 7) | (r[3] >> 1)) >>> 0,
    chainKey: toB64(randomBytes(32)),
    iteration: 0,
    signingPub: toB64(signing.pub),
    signingPriv: toB64(signing.priv),
    skipped: [],
  };
}

export const distributionOf = (groupId: string, s: SenderKeyState): SenderKeyDistribution => ({
  groupId, keyId: s.keyId, iteration: s.iteration, chainKey: s.chainKey, signingPub: s.signingPub,
});
export const fromDistribution = (d: SenderKeyDistribution): SenderKeyState => ({
  keyId: d.keyId, chainKey: d.chainKey, iteration: d.iteration, signingPub: d.signingPub, skipped: [],
});

const step = (ck: Bytes): [Bytes, Bytes] => [mac(ck, Uint8Array.of(2)), mac(ck, Uint8Array.of(1))];
const adOf = (groupId: string, senderId: string, kid: number, it: number) => utf8(`PingUp-Group-v1|${groupId}|${senderId}|${kid}|${it}`);

export function groupEncrypt(state: SenderKeyState, groupId: string, senderId: string, plaintext: Bytes): { state: SenderKeyState; message: GroupCiphertext } {
  if (!state.signingPriv) throw new Error('not_my_sender_key');
  const [next, mk] = step(fromB64(state.chainKey));
  const ad = adOf(groupId, senderId, state.keyId, state.iteration);
  const ct = encryptWithMessageKey(mk, plaintext, ad);
  const sig = sign(fromB64(state.signingPriv), concat(ad, ct));
  return {
    state: { ...state, chainKey: toB64(next), iteration: state.iteration + 1 },
    message: { kid: state.keyId, it: state.iteration, ct: toB64(ct), sig: toB64(sig) },
  };
}

export function groupDecrypt(state: SenderKeyState, groupId: string, senderId: string, m: GroupCiphertext): { state: SenderKeyState; plaintext: Bytes } {
  if (m.kid !== state.keyId) throw new Error('unknown_sender_key');
  const ad = adOf(groupId, senderId, m.kid, m.it);
  const ct = fromB64(m.ct);
  if (!verify(fromB64(state.signingPub), concat(ad, ct), fromB64(m.sig))) throw new Error('bad_signature');
  const s: SenderKeyState = { ...state, skipped: state.skipped.map(([i, k]) => [i, k]) };
  if (m.it < s.iteration) {
    const i = s.skipped.findIndex(([it]) => it === m.it);
    if (i < 0) throw new Error('duplicate_message');
    const plaintext = decryptWithMessageKey(fromB64(s.skipped[i][1]), ct, ad);
    s.skipped.splice(i, 1);
    return { state: s, plaintext };
  }
  if (m.it - s.iteration > MAX_FORWARD) throw new Error('too_many_skipped');
  let ck = fromB64(s.chainKey);
  for (let it = s.iteration; it < m.it; it++) {
    const [next, mk] = step(ck);
    s.skipped.push([it, toB64(mk)]);
    ck = next;
  }
  if (s.skipped.length > MAX_SKIPPED) s.skipped.splice(0, s.skipped.length - MAX_SKIPPED);
  const [next, mk] = step(ck);
  const plaintext = decryptWithMessageKey(mk, ct, ad);
  s.chainKey = toB64(next);
  s.iteration = m.it + 1;
  return { state: s, plaintext };
}
