import { z } from 'zod';
import { LIMITS, cleanText, emoji, requiredText, uuid } from './common.js';

/** Keep in step with the app's lib/statusStyle.ts. */
export const MAX_STATUS_MENTIONS = 20;
/** Longest voice status (WhatsApp: 30 s) and video status, in seconds. */
export const MAX_VOICE_STATUS_SEC = 30;
export const MAX_VIDEO_STATUS_SEC = 90;
/** How much of a song plays on a status. */
export const MAX_MUSIC_SEC = 30;

export const STATUS_FONTS = ['bold', 'display', 'serif', 'mono', 'light', 'script'] as const;
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
/** Text statuses: a two-colour gradient (old apps draw `background`, its first colour) and alignment. */
export const statusStyleSchema = z.object({ gradient: z.tuple([hex, hex]).optional(), align: z.enum(['left', 'center', 'right']).optional() });

export const postStatusSchema = z.object({
  kind: z.enum(['text', 'image', 'video', 'voice']),
  text: cleanText(LIMITS.statusText, { multiline: true }).optional(),
  caption: cleanText(LIMITS.caption, { multiline: true }).optional(),
  media: z
    .object({ url: z.url({ protocol: /^https?$/ }).max(2048), key: z.string().max(512).optional(), mimeType: z.string().regex(/^(image|video|audio)\//), size: z.number().int().min(1).max(64 * 1024 * 1024), durationSec: z.number().min(0).max(MAX_VIDEO_STATUS_SEC + 5).optional() })
    .optional(),
  /** text and voice statuses */
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /** text statuses: the typeface the app draws the text in (a fixed set, nothing free-form) */
  font: z.enum(STATUS_FONTS).optional(),
  style: statusStyleSchema.optional(),
  /** a song (uploaded like other status media) and which part plays: photo, text and video statuses */
  music: z
    .object({
      url: z.url({ protocol: /^https?$/ }).max(2048),
      key: z.string().max(512).optional(),
      mimeType: z.string().regex(/^audio\//),
      size: z.number().int().min(1).max(16 * 1024 * 1024),
      title: requiredText(120),
      artist: cleanText(120).optional(),
      startSec: z.number().min(0).max(3600),
      durationSec: z.number().min(3).max(MAX_MUSIC_SEC),
    })
    .optional(),
  /** video statuses: the stickers / text / drawing layer (a PNG with transparency) */
  overlay: z
    .object({ url: z.url({ protocol: /^https?$/ }).max(2048), key: z.string().max(512).optional(), mimeType: z.literal('image/png'), size: z.number().int().min(1).max(8 * 1024 * 1024) })
    .optional(),
  /** let the people who see it share it */
  allowShare: z.boolean().optional(),
  /** contacts (my status privacy setting) or only my close friends */
  audience: z.enum(['contacts', 'close_friends']).optional(),
  /** people to mention (@) — each must be able to see this status */
  mentions: z.array(uuid).max(MAX_STATUS_MENTIONS).optional(),
  /** the phone's id for this post, so a retry never posts it twice */
  clientId: z.string().min(1).max(64).optional(),
});

export const closeFriendsSchema = z.object({ userIds: z.array(uuid).max(1000) });

export const statusReactSchema = z.object({ emoji: emoji.nullable() });
export const statusReplySchema = z.object({
  text: requiredText(LIMITS.message, { multiline: true }),
  clientMessageId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
});
/** Status privacy. `except` / `only` replace those lists (both are kept, whichever is chosen); the older `userIds`
 *  replaces the list of the chosen audience. */
export const audienceSchema = z.object({
  audience: z.enum(['contacts', 'except', 'only']),
  userIds: z.array(uuid).max(1000).optional(),
  except: z.array(uuid).max(1000).optional(),
  only: z.array(uuid).max(1000).optional(),
});

/** Most scheduled statuses one account can have waiting. */
export const MAX_SCHEDULED_STATUSES = 30;
export const scheduleStatusSchema = postStatusSchema.extend({ publishAt: z.iso.datetime({ offset: true }) });
export const rescheduleStatusSchema = z.object({ publishAt: z.iso.datetime({ offset: true }) });
