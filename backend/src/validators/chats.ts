import { z } from 'zod';
import { LIMITS, cleanText, emoji, requiredText, uuid, uuidList } from './common.js';

export const directSchema = z.object({ userId: uuid });

export const chatActionSchema = z.object({
  chatIds: uuidList(100),
  action: z.enum(['pin', 'unpin', 'mute', 'unmute', 'archive', 'unarchive', 'read', 'unread', 'favorite', 'unfavorite']),
  /** mute duration; omit = always. The app offers 8 h / 1 week / always, but a mute chosen offline is sent later
   *  with the time it has left, so any whole number of seconds from 1 minute to 1 week. */
  muteSeconds: z.number().int().min(60).max(604_800).optional(),
});

/** ago: ms since a chat was deleted offline (at most a year) */
export const deleteChatQuerySchema = z.object({ ago: z.coerce.number().int().min(0).max(31_536_000_000).default(0) });
export const clearSchema = z.object({ keepStarred: z.boolean().default(true) });
export const disappearingSchema = z.object({ seconds: z.union([z.literal(0), z.literal(86_400), z.literal(604_800), z.literal(7_776_000)]) });

const media = z.object({
  url: z.url({ protocol: /^https?$/ }).max(2048),
  key: z.string().max(512).optional(),
  mimeType: z.string().max(128),
  size: z.number().int().min(1).max(100 * 1024 * 1024),
  width: z.number().int().min(1).max(20_000).optional(),
  height: z.number().int().min(1).max(20_000).optional(),
  durationSec: z.number().min(0).max(36_000).optional(),
  fileName: z.string().max(255).optional(),
});

/** Client message ids: what the app's offline queue generates (e.g. "m-lx1k2-ab12c"). */
export const clientMessageId = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, 'Invalid client message id');

export const sendMessageSchema = z
  .object({
    chatId: uuid,
    clientMessageId,
    kind: z.enum(['text', 'image', 'video', 'audio', 'document', 'poll']).default('text'),
    text: cleanText(LIMITS.message, { multiline: true }).optional(),
    media: media.optional(),
    replyToId: uuid.optional(),
    /** re-sending a saved copy of a forwarded file whose cloud copy was already cleaned up */
    forwarded: z.boolean().optional(),
    poll: z
      .object({
        question: requiredText(LIMITS.pollQuestion),
        options: z.array(requiredText(LIMITS.pollOption)).min(2).max(12).refine((o) => new Set(o.map((x) => x.toLowerCase())).size === o.length, 'Options must be different'),
        allowMultiple: z.boolean().default(false),
      })
      .optional(),
  })
  .transform((v) => (v.kind !== 'text' && v.kind !== 'poll' && v.text ? { ...v, text: v.text.slice(0, LIMITS.caption) } : v));

export const editSchema = z.object({ text: requiredText(LIMITS.message, { multiline: true }) });
export const deleteSchema = z.object({ forEveryone: z.boolean().default(false) });
export const reactSchema = z.object({ emoji: emoji.nullable() });
export const starSchema = z.object({ starred: z.boolean() });
export const forwardSchema = z.object({ messageIds: uuidList(10), chatIds: uuidList(5) });
export const voteSchema = z.object({ optionIds: z.array(uuid).max(12) });
export const cancelSendsSchema = z.object({ clientMessageIds: z.array(clientMessageId).min(1).max(100) });
export const deliveredSchema = z.object({ messageIds: z.array(uuid).min(1).max(500) });
export const mediaDownloadedSchema = z.object({ messageIds: z.array(uuid).min(1).max(200) });
export const readSchema = z.object({ chatId: uuid, upToMessageId: uuid.optional() });
export const syncSchema = z.object({ since: z.iso.datetime({ offset: true }).optional() });
export const typingSchema = z.object({ chatId: uuid, isTyping: z.boolean() });
export const hideSchema = z.object({ messageIds: uuidList(100) });

/* ---------------- end-to-end encryption ---------------- */
const b64 = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Must be base64');
const keyId = z.number().int().min(0).max(2 ** 31 - 1);
export const bundleSchema = z.object({
  registrationId: z.number().int().min(1).max(16380),
  identityKey: b64(64),
  signedPreKey: z.object({ keyId, publicKey: b64(64), signature: b64(128) }),
  oneTimePreKeys: z.array(z.object({ keyId, publicKey: b64(64) })).max(200),
  replace: z.boolean().optional(),
});
export const identitiesSchema = z.object({ userIds: uuidList(500) });
export const bundlesSchema = z.object({ userIds: uuidList(100) });
export const relayMessageId = z.string().regex(/^[A-Za-z0-9_:.-]{1,80}$/, 'Invalid message id');
export const relaySendSchema = z.object({
  chatId: uuid,
  messageId: relayMessageId,
  envelopes: z.array(z.object({ to: uuid, type: z.enum(['prekey', 'msg', 'group']), body: z.string().min(2).max(300_000) })).min(1).max(1024),
  /** group messages: the sender-key ciphertext shared by every envelope, sent once */
  group: z.string().min(2).max(300_000).optional(),
  mediaKeys: z.array(z.string().max(300)).max(10).optional(),
  control: z.boolean().optional(),
  /** a reaction (a control message): who gets the "reacted to your message" notification — no emoji, no content */
  notify: z.union([z.object({ kind: z.literal('reaction'), to: uuid }), z.object({ kind: z.literal('everyone') })]).optional(),
});
export const relayAckSchema = z.object({ ids: z.array(uuid).min(1).max(500) });
export const relayPendingSchema = z.object({ after: z.coerce.number().int().min(0).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) });
export const relayMediaSchema = z.object({ keys: z.array(z.string().max(300)).min(1).max(200) });
