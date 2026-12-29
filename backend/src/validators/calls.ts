import { z } from 'zod';
import { uuid } from './common.js';

export const inviteSchema = z.object({ toUserId: uuid, media: z.enum(['voice', 'video']) });
export const callIdSchema = z.object({ callId: uuid });
/** call waiting: put a call on hold, or resume it (which holds my other call) */
export const holdSchema = z.object({ callId: uuid, held: z.boolean() });
/** SDP blobs are a few KB (more with many codecs and gathered candidates); capped so the relay isn't a file pipe. */
export const sdpSchema = z.object({ callId: uuid, sdp: z.object({ type: z.enum(['offer', 'answer']), sdp: z.string().max(32_000) }) });
export const iceSchema = z.object({
  callId: uuid,
  candidate: z.object({ candidate: z.string().max(2_000), sdpMid: z.string().max(64).nullable().optional(), sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional() }),
});
export const screenShareSchema = z.object({ callId: uuid });
export const recordingStartSchema = z.object({ callId: uuid, mode: z.enum(['manual', 'auto']).default('manual') });
/** Calls tab: delete some entries from my call log (long-press → select → delete) */
export const callLogDeleteSchema = z.object({ callIds: z.array(uuid).min(1).max(200) });
export const mediaStateSchema = z.object({ callId: uuid, video: z.boolean(), lowData: z.boolean() });
/** "Add participant" on a live 1-to-1 call (the room limit is checked by the call manager) */
export const addPeopleSchema = z.object({ callId: uuid, userIds: z.array(uuid).min(1).max(10) });

export const uploadSchema = z.object({
  purpose: z.enum(['message', 'status', 'avatar']),
  mimeType: z.string().max(128),
  size: z.number().int().min(1).max(200 * 1024 * 1024),
});

/* group calls (mesh, up to 4) and call links */
const media = z.enum(['voice', 'video']);
export const linkCode = z.string().regex(/^[A-Za-z0-9]{6,24}$/);
export const gcallStartSchema = z.object({ userIds: z.array(uuid).max(10).optional(), chatId: uuid.optional(), media }).refine((d) => d.chatId || d.userIds?.length, { message: 'Pick people to call' });
export const roomSchema = z.object({ roomId: uuid });
export const gcallAddSchema = z.object({ roomId: uuid, userIds: z.array(uuid).min(1).max(10) });
export const gcallSignalSchema = z.object({
  roomId: uuid,
  to: uuid,
  kind: z.enum(['offer', 'answer', 'ice']),
  sdp: z.object({ type: z.enum(['offer', 'answer']), sdp: z.string().max(32_000) }).optional(),
  candidate: z.object({ candidate: z.string().max(2_000), sdpMid: z.string().max(64).nullable().optional(), sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional() }).optional(),
});
/** `screen`: the video is their shared screen */
export const gcallMediaSchema = z.object({ roomId: uuid, muted: z.boolean(), video: z.boolean(), screen: z.boolean().optional(), lowData: z.boolean().optional() });
/** In-call reactions: a fixed set, so nothing else can ride along. */
export const CALL_REACTIONS = ['👍', '❤️', '😂', '😮', '💀', '👏', '🎉'] as const;
const reaction = z.enum(CALL_REACTIONS);
export const gcallReactSchema = z.object({ roomId: uuid, emoji: reaction });
export const gcallHandSchema = z.object({ roomId: uuid, raised: z.boolean() });
export const gcallMutePeerSchema = z.object({ roomId: uuid, userId: uuid });
export const gcallChatSchema = z.object({ chatId: uuid });
// external: held for a call in another app (SIM, WhatsApp), not a Vaanio 1-to-1 call
export const gcallHoldSchema = z.object({ roomId: uuid, held: z.boolean(), external: z.boolean().optional() });
export const callReactSchema = z.object({ callId: uuid, emoji: reaction });
export const linkJoinSchema = z.object({ code: linkCode });
export const admitSchema = z.object({ roomId: uuid, userId: uuid, allow: z.boolean() });
export const createLinkSchema = z.object({ media: media.default('video'), requireApproval: z.boolean().default(false) });
export const updateLinkSchema = z.object({ media: media.optional(), requireApproval: z.boolean().optional(), revoke: z.boolean().optional() });
export const callEventSchema = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1024).nullable().optional(),
  cover: z.string().max(2048).nullable().optional(),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  media: media.default('video'),
  requireApproval: z.boolean().default(false),
  reminderMinutes: z.union([z.literal(15), z.literal(30), z.literal(60), z.literal(1440)]).nullable().default(15),
  guestIds: z.array(uuid).max(10).default([]),
});
export const rsvpSchema = z.object({ going: z.boolean() });
