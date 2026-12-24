import { z } from 'zod';
import { relaySendSchema } from './chats.js';
import { uuid, uuidList } from './common.js';

export const scheduleSchema = relaySendSchema.omit({ control: true }).extend({ sendAt: z.iso.datetime({ offset: true }) });
export const scheduledListSchema = z.object({ chatId: uuid.optional() });
export const gifSearchSchema = z.object({
  q: z.string().max(100).default(''),
  kind: z.enum(['gifs', 'stickers']).default('gifs'),
  pos: z.string().regex(/^\d{1,5}$/).optional(),
  locale: z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/).optional(),
});
export const broadcastReachSchema = z.object({ userIds: uuidList(256) });
