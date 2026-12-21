/**
 * What travels inside the encryption. The server only ever sees `WireEnvelope`s: who it's for, a
 * type ('prekey' | 'msg' | 'group') and an opaque body. Everything a person wrote — text, captions,
 * file keys, reactions, edits, read receipts — is a `Payload`, encrypted before it leaves the phone.
 */
import type { Header, } from './ratchet';
import type { EncryptedMediaRef } from './media';
import type { GroupCiphertext, SenderKeyDistribution } from './senderKeys';
import type { PreKeyHeader } from './x3dh';

export type EnvelopeType = 'prekey' | 'msg' | 'group';
export interface WireEnvelope { to: string; type: EnvelopeType; body: string }

/** Pairwise (Double Ratchet) body. `pk` is present until the other side has replied once. */
export interface PairwiseBody { v: 1; h: Header; pk?: PreKeyHeader; ct: string }
/** Group body: optional pairwise-encrypted sender key (`d`) + the group ciphertext. */
export interface GroupBody { v: 1; d?: PairwiseBody; g: GroupCiphertext }

export type ContentKind = 'text' | 'image' | 'video' | 'voice' | 'document' | 'poll';
export interface QuotedRef { id: string; senderId: string; text: string; kind: string }

export type Payload =
  | {
      t: 'msg'; chatId: string; id: string; kind: ContentKind; at: number;
      text?: string; caption?: string; durationSec?: number; media?: EncryptedMediaRef;
      replyTo?: QuotedRef; forwarded?: boolean;
      /** photos only: open once, then gone */
      viewOnce?: boolean;
      poll?: { question: string; options: { id: string; text: string }[]; multi?: boolean };
      /** disappearing messages: seconds after `at` this message is deleted (24 h / 7 d / 90 d) */
      ttl?: number;
    }
  | { t: 'receipt'; chatId: string; ids: string[]; status: 'delivered' | 'read' }
  | { t: 'reaction'; chatId: string; id: string; emoji: string | null }
  | { t: 'edit'; chatId: string; id: string; text: string }
  | { t: 'delete'; chatId: string; id: string }
  | { t: 'vote'; chatId: string; id: string; optionIds: string[] }
  /** internal: my sender key for a group, sent pairwise */
  | { t: 'skdm'; chatId: string; dist: SenderKeyDistribution }
  /**
   * "I couldn't decrypt your message": sent after the receiver dropped its broken session (so this one
   * goes out as a fresh X3DH pre-key message, which rebuilds the session). In a group it also asks the
   * sender to hand over their group key again.
   */
  | { t: 'resync'; chatId: string };

export type ControlPayload = Exclude<Payload, { t: 'msg' } | { t: 'skdm' }>;

const MAX_TEXT = 65_536;
const str = (v: unknown, max = MAX_TEXT): v is string => typeof v === 'string' && v.length <= max;
const optStr = (v: unknown, max = MAX_TEXT) => v === undefined || str(v, max);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ID = /^[A-Za-z0-9_:.-]{1,80}$/;
const id = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const b64 = (v: unknown, max = 200) => typeof v === 'string' && v.length <= max && /^[A-Za-z0-9+/=]*$/.test(v);

function validMedia(m: unknown): m is EncryptedMediaRef {
  if (!m || typeof m !== 'object') return false;
  const x = m as Record<string, unknown>;
  return str(x.url, 2048) && /^https?:\/\//.test(x.url as string) && b64(x.key, 64) && b64(x.iv, 32) && b64(x.sha256, 64)
    && str(x.mimeType, 120) && num(x.size) && optStr(x.storageKey, 300) && optStr(x.fileName, 255)
    && (x.width === undefined || num(x.width)) && (x.height === undefined || num(x.height)) && (x.durationSec === undefined || num(x.durationSec))
    && (x.thumb === undefined || (str(x.thumb, 16_000) && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(x.thumb as string)))
    && (x.gif === undefined || x.gif === true);
}

/**
 * Strict parse of a decrypted payload — a buggy or hostile sender can't push odd shapes into the
 * store. Returns null for anything unexpected (it's then dropped, not rendered).
 */
export function parsePayload(json: string): Payload | null {
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!p || typeof p !== 'object' || !id(p.chatId)) return null;
  switch (p.t) {
    case 'msg': {
      if (!id(p.id) || !num(p.at) || !['text', 'image', 'video', 'voice', 'document', 'poll'].includes(p.kind as string)) return null;
      if (!optStr(p.text) || !optStr(p.caption) || (p.durationSec !== undefined && !num(p.durationSec))) return null;
      if (p.media !== undefined && !validMedia(p.media)) return null;
      if (p.viewOnce !== undefined && (p.viewOnce !== true || (p.kind !== 'image' && p.kind !== 'video'))) return null;
      if (p.ttl !== undefined && ![86_400, 604_800, 7_776_000].includes(p.ttl as number)) return null;
      if (p.kind === 'text' && !str(p.text)) return null;
      if ((p.kind === 'image' || p.kind === 'video' || p.kind === 'voice' || p.kind === 'document') && !p.media) return null;
      if (p.replyTo !== undefined) {
        const r = p.replyTo as Record<string, unknown>;
        if (!r || !id(r.id) || !id(r.senderId) || !str(r.text, 400) || !str(r.kind, 16)) return null;
      }
      if (p.poll !== undefined || p.kind === 'poll') {
        const q = p.poll as Record<string, unknown> | undefined;
        if (!q || !str(q.question, 255) || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 12) return null;
        if (!q.options.every((o: { id?: unknown; text?: unknown }) => id(o?.id) && str(o?.text, 100))) return null;
      }
      return p as Payload;
    }
    case 'receipt':
      return Array.isArray(p.ids) && p.ids.length <= 500 && p.ids.every(id) && (p.status === 'delivered' || p.status === 'read') ? (p as Payload) : null;
    case 'reaction':
      return id(p.id) && (p.emoji === null || str(p.emoji, 16)) ? (p as Payload) : null;
    case 'edit':
      return id(p.id) && str(p.text) ? (p as Payload) : null;
    case 'delete':
      return id(p.id) ? (p as Payload) : null;
    case 'vote':
      return id(p.id) && Array.isArray(p.optionIds) && p.optionIds.length <= 12 && p.optionIds.every(id) ? (p as Payload) : null;
    case 'resync':
      return p as Payload;
    case 'skdm': {
      const d = p.dist as Record<string, unknown> | undefined;
      return d && d.groupId === p.chatId && num(d.keyId) && num(d.iteration) && b64(d.chainKey, 64) && b64(d.signingPub, 64) ? (p as Payload) : null;
    }
    default:
      return null;
  }
}
