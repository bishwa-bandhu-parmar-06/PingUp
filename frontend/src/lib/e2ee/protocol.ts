/** What travels inside the encryption. The server only ever sees `WireEnvelope`s: who it's for, a type ('prekey' |
 *  'msg' | 'group') and an opaque body. */
import type { Header, } from './ratchet';
import type { EncryptedMediaRef } from './media';
import type { GroupCiphertext, SenderKeyDistribution } from './senderKeys';
import type { PreKeyHeader } from './x3dh';
import { validContact, validLocation, type SharedContact, type SharedLocation } from '../shareCards';
import { cleanPreview } from '../linkPreview';
import type { LinkPreview } from '@/data/types';

export type EnvelopeType = 'prekey' | 'msg' | 'group';
export interface WireEnvelope { to: string; type: EnvelopeType; body: string }

/** Pairwise (Double Ratchet) body. `pk` is present until the other side has replied once. */
export interface PairwiseBody { v: 1; h: Header; pk?: PreKeyHeader; ct: string }
/** Group body: optional pairwise-encrypted sender key (`d`) + the group ciphertext. */
export interface GroupBody { v: 1; d?: PairwiseBody; g: GroupCiphertext }

export type ContentKind = 'text' | 'image' | 'video' | 'voice' | 'document' | 'poll' | 'contact' | 'location';
export interface QuotedRef {
  id: string; senderId: string; text: string; kind: string;
  /** "Reply privately": the group the quote came from */
  fromChat?: string; fromTitle?: string;
}

export type Payload =
  | {
      t: 'msg'; chatId: string; id: string; kind: ContentKind; at: number;
      text?: string; caption?: string; durationSec?: number; media?: EncryptedMediaRef;
      replyTo?: QuotedRef; forwarded?: boolean;
      /** photos only: open once, then gone */
      viewOnce?: boolean;
      poll?: { question: string; options: { id: string; text: string }[]; multi?: boolean };
      contact?: SharedContact;
      location?: SharedLocation;
      /** disappearing messages: seconds after `at` this message is deleted (24 h / 7 d / 90 d) */
      ttl?: number;
      /** groups: an admin's @everyone (receivers check the sender is an admin) */
      everyone?: true;
      /** text: the link card made on the sender's phone */
      preview?: LinkPreview;
      /** image: show as a sticker */
      sticker?: { pack?: string };
    }
  | { t: 'receipt'; chatId: string; ids: string[]; status: 'delivered' | 'read' }
  | { t: 'reaction'; chatId: string; id: string; emoji: string | null }
  | { t: 'edit'; chatId: string; id: string; text: string }
  | { t: 'delete'; chatId: string; id: string }
  | { t: 'vote'; chatId: string; id: string; optionIds: string[] }
  /** internal: my sender key for a group, sent pairwise */
  | { t: 'skdm'; chatId: string; dist: SenderKeyDistribution }
  /** "I couldn't decrypt your message": sent after the receiver dropped its broken session (so this one goes out as
   *  a fresh X3DH pre-key message, which rebuilds the session). */
  | { t: 'resync'; chatId: string }
  /** "Keep in chat": a disappearing message stays until it's un-kept */
  | { t: 'keep'; chatId: string; id: string; keep: boolean };

const MAX_TEXT = 65_536;
const KINDS: readonly string[] = ['text', 'image', 'video', 'voice', 'document', 'poll', 'contact', 'location'] satisfies ContentKind[];
/** shown in place of a message of a kind this version doesn't know */
export const UNKNOWN_KIND_TEXT = 'Update PingUp to see this message';
const str = (v: unknown, max = MAX_TEXT): v is string => typeof v === 'string' && v.length <= max;
const optStr = (v: unknown, max = MAX_TEXT) => v === undefined || str(v, max);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ID = /^[A-Za-z0-9_:.-]{1,80}$/;
const id = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const b64 = (v: unknown, max = 200) => typeof v === 'string' && v.length <= max && /^[A-Za-z0-9+/=]*$/.test(v);

/** the other files of a blob stored in parts */
const validParts = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length < 10
  && v.every((x) => !!x && typeof x === 'object' && str(x.url, 2048) && /^https?:\/\//.test(x.url) && optStr(x.storageKey, 300));
function validMedia(m: unknown): m is EncryptedMediaRef {
  if (!m || typeof m !== 'object') return false;
  const x = m as Record<string, unknown>;
  return str(x.url, 2048) && /^https?:\/\//.test(x.url as string) && b64(x.key, 64) && b64(x.iv, 32) && b64(x.sha256, 64)
    && str(x.mimeType, 120) && num(x.size) && optStr(x.storageKey, 300) && optStr(x.fileName, 255)
    && (x.width === undefined || num(x.width)) && (x.height === undefined || num(x.height)) && (x.durationSec === undefined || num(x.durationSec))
    && (x.thumb === undefined || (str(x.thumb, 16_000) && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(x.thumb as string)))
    && (x.gif === undefined || x.gif === true) && (x.parts === undefined || validParts(x.parts));
}

/** Strict parse of a decrypted payload — a buggy or hostile sender can't push odd shapes into the store. Returns
 *  null for anything unexpected (it's then dropped, not rendered). */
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
      if (!id(p.id) || !num(p.at)) return null;
      const ttl = [86_400, 604_800, 7_776_000].includes(p.ttl as number) ? (p.ttl as number) : undefined;
      // a kind from a newer app: say so instead of losing the message
      if (typeof p.kind === 'string' && /^[a-z][a-z0-9_]{0,23}$/i.test(p.kind) && !KINDS.includes(p.kind)) {
        return { t: 'msg', chatId: p.chatId, id: p.id, kind: 'text', at: p.at, text: UNKNOWN_KIND_TEXT, ...(ttl ? { ttl } : {}) };
      }
      if (!KINDS.includes(p.kind as string)) return null;
      if (!optStr(p.text) || !optStr(p.caption) || (p.durationSec !== undefined && !num(p.durationSec))) return null;
      if (p.media !== undefined && !validMedia(p.media)) return null;
      if (p.viewOnce !== undefined && (p.viewOnce !== true || (p.kind !== 'image' && p.kind !== 'video'))) return null;
      if (p.everyone !== undefined && p.everyone !== true) return null;
      if (p.ttl !== undefined && !ttl) return null;
      if (p.kind === 'text' && !str(p.text)) return null;
      // a card must carry its content, and only its own kind may carry it
      if ((p.kind === 'contact') !== (p.contact !== undefined) || (p.contact !== undefined && !validContact(p.contact))) return null;
      if ((p.kind === 'location') !== (p.location !== undefined) || (p.location !== undefined && !validLocation(p.location))) return null;
      // keep only the known fields (no extra keys ride along into the store)
      if (p.contact) {
        const c = p.contact as SharedContact;
        p.contact = { name: c.name, phones: c.phones.map((x) => ({ number: x.number, ...(x.label ? { label: x.label } : {}), ...(x.e164 ? { e164: x.e164 } : {}) })) };
      }
      if (p.location) {
        const l = p.location as SharedLocation;
        p.location = l.accuracy === undefined ? { lat: l.lat, lng: l.lng } : { lat: l.lat, lng: l.lng, accuracy: l.accuracy };
      }
      if ((p.kind === 'image' || p.kind === 'video' || p.kind === 'voice' || p.kind === 'document') && !p.media) return null;
      // optional extras: a bad one is dropped, the message stays
      if (p.preview !== undefined) {
        // the card must be for a link the text shows (otherwise it could show one site and open another)
        const card = p.kind === 'text' ? cleanPreview(p.preview, typeof p.text === 'string' ? p.text : '') : null;
        if (card) p.preview = card;
        else delete p.preview;
      }
      if (p.sticker !== undefined) {
        const st = p.sticker as { pack?: unknown } | null;
        if (p.kind === 'image' && st && typeof st === 'object') p.sticker = typeof st.pack === 'string' && st.pack.length <= 60 ? { pack: st.pack } : {};
        else delete p.sticker;
      }
      if (p.replyTo !== undefined) {
        const r = p.replyTo as Record<string, unknown>;
        if (!r || !id(r.id) || !id(r.senderId) || !str(r.text, 400) || !str(r.kind, 16)) return null;
        if ((r.fromChat !== undefined && !id(r.fromChat)) || !optStr(r.fromTitle, 100)) return null;
        p.replyTo = { id: r.id, senderId: r.senderId, text: r.text, kind: r.kind, ...(r.fromChat ? { fromChat: r.fromChat, fromTitle: r.fromTitle } : {}) };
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
    case 'keep':
      return id(p.id) && typeof p.keep === 'boolean' ? (p as Payload) : null;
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
