import { and, desc, eq } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { chatMembers, chats, reports, users, type ReportEvidence } from '../db/schema.js';
import { GRIEVANCE_ACK_HOURS, GRIEVANCE_RESOLVE_DAYS, URGENT_ACTION_HOURS } from '../legal.js';
import { randomCode } from '../utils/crypto.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { exitGroup } from './group.service.js';
import { block } from './user.service.js';

/**
 * Abuse reports — the in-app half of the IT Rules 2021 grievance mechanism and Google Play's UGC policy.
 *
 * End-to-end encryption stays intact: the server never sees chat content on its own. A message report
 * carries only the messages the reporter chose to attach, decrypted on their own phone (the same model
 * as forwarding). Nothing else about the chat is read.
 */

export type ReportReason = (typeof reports.$inferInsert)['reason'];
export interface ReportInput {
  targetType: 'user' | 'message' | 'group';
  targetUserId?: string;
  chatId?: string;
  messageId?: string;
  reason: ReportReason;
  details?: string;
  evidence: ReportEvidence[];
  /** also block the reported person (user / message reports) */
  block?: boolean;
  /** also leave the reported group */
  exitGroup?: boolean;
}

/** Categories reviewed first (IT Rules: intimate imagery and impersonation have a removal window of hours). */
const URGENT: ReportReason[] = ['child_safety', 'sexual', 'violence', 'impersonation'];

export async function createReport(ctx: AppContext, me: string, input: ReportInput) {
  if (input.targetUserId === me) throw badRequest('cannot_report_self', 'You can’t report yourself');

  // what the reporter can legitimately point at: a chat they're (or were) in, a user that exists
  let chatType: 'direct' | 'group' | undefined;
  if (input.chatId) {
    const [row] = await ctx.db
      .select({ type: chats.type })
      .from(chatMembers)
      .innerJoin(chats, eq(chats.id, chatMembers.chatId))
      .where(and(eq(chatMembers.chatId, input.chatId), eq(chatMembers.userId, me)))
      .limit(1);
    if (!row) throw notFound('Chat');
    chatType = row.type;
  }
  if (input.targetType === 'group' && chatType !== 'group') throw badRequest('not_a_group', 'Pick the group you want to report');
  if (input.targetType === 'message' && (!input.chatId || !input.evidence.length)) {
    throw badRequest('evidence_required', 'Choose at least one message to include in the report');
  }
  if (input.targetType === 'user' && !input.targetUserId) throw badRequest('validation_failed', 'Pick the person you want to report');
  if (input.targetUserId) {
    const [u] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, input.targetUserId)).limit(1);
    if (!u) throw notFound('User');
  }
  // reporting a person with only your own messages attached isn't evidence of anything
  if (input.targetType !== 'group' && input.evidence.length && input.evidence.every((e) => e.senderId === me)) {
    throw forbidden('evidence_own_only', 'Include at least one message from the person you’re reporting');
  }

  let reference = '';
  let row: typeof reports.$inferSelect | undefined;
  for (let i = 0; i < 3 && !row; i++) {
    reference = `PU-${randomCode(6).toUpperCase()}`;
    [row] = await ctx.db
      .insert(reports)
      .values({
        reference,
        reporterId: me,
        targetType: input.targetType,
        targetUserId: input.targetUserId ?? null,
        chatId: input.chatId ?? null,
        messageId: input.messageId ?? null,
        reason: input.reason,
        details: input.details || null,
        evidence: input.evidence,
      })
      .onConflictDoNothing()
      .returning();
  }
  if (!row) throw new Error('could not allocate a report reference');

  // optional follow-ups the reporter asked for
  if (input.block && input.targetUserId) await block(ctx, me, input.targetUserId).catch(() => {});
  if (input.exitGroup && input.targetType === 'group' && input.chatId) await exitGroup(ctx, me, input.chatId).catch(() => {});

  // ids only — never the reporter's text or the attached messages
  logger.security('report_filed', { reportId: row.id, reference, targetType: row.targetType, reason: row.reason, urgent: URGENT.includes(row.reason) });
  notifyGrievanceOfficer(ctx, row);

  return {
    id: row.id,
    reference,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    message: `Report ${reference} received. We acknowledge reports within ${GRIEVANCE_ACK_HOURS} hours and aim to resolve them within ${GRIEVANCE_RESOLVE_DAYS} days.`,
  };
}

/** My reports and where they stand (grievance tracking). */
export async function listMyReports(ctx: AppContext, me: string) {
  const rows = await ctx.db
    .select({ id: reports.id, reference: reports.reference, targetType: reports.targetType, reason: reports.reason, status: reports.status, createdAt: reports.createdAt, resolvedAt: reports.resolvedAt, resolutionNote: reports.resolutionNote })
    .from(reports)
    .where(eq(reports.reporterId, me))
    .orderBy(desc(reports.createdAt))
    .limit(50);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), resolvedAt: r.resolvedAt?.toISOString() ?? null }));
}

/** Heads-up to the Grievance Officer's inbox (no message content — that stays in the database). */
function notifyGrievanceOfficer(ctx: AppContext, r: typeof reports.$inferSelect) {
  const to = ctx.config.grievanceEmail;
  if (!to) return;
  const urgent = URGENT.includes(r.reason);
  const subject = `${urgent ? '[URGENT] ' : ''}PingUp report ${r.reference}: ${r.reason} (${r.targetType})`;
  const text = [
    `New report ${r.reference}`,
    `Category: ${r.reason}${urgent ? ` — act within ${URGENT_ACTION_HOURS} hours` : ''}`,
    `Target: ${r.targetType}${r.targetUserId ? ` · user ${r.targetUserId}` : ''}${r.chatId ? ` · chat ${r.chatId}` : ''}`,
    // a user report that points at one item without a chat is a status update
    ...(r.targetType === 'user' && r.messageId && !r.chatId ? [`Status update: ${r.messageId} — its media is deleted 24 hours after posting; review it before then`] : []),
    `Attached messages: ${r.evidence.length}`,
    `Filed: ${r.createdAt.toISOString()}`,
    '',
    `Acknowledge within ${GRIEVANCE_ACK_HOURS} hours; resolve within ${GRIEVANCE_RESOLVE_DAYS} days (IT Rules 2021, Rule 3(2)).`,
    'Open the reports table for the details and the attached messages.',
  ].join('\n');
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  void ctx.mailer
    .send({ to, subject, text, html: `<pre style="font-family:monospace">${esc(text)}</pre>` })
    .catch((e: unknown) => logger.warn('grievance notification failed', { reportId: r.id, err: (e as Error).message }));
}
