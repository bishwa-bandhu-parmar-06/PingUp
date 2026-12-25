/** Legal helpers: documents, the consent / deletion / report API calls, and a report's evidence. */
import { contactText, locationText } from '@/lib/shareCards';
import type { Message } from '@/data/types';
import type { ApiClient, ApiUser } from '@/services/api/client';
import { LEGAL_CONTACT, LEGAL_DOCS, LEGAL_MIN_AGE, LEGAL_VERSION } from './legalDocs.generated';
import type { LegalDocId } from './legalTypes';
import { t, type TKey } from '@/i18n/core';

export { LEGAL_CONTACT, LEGAL_DOCS, LEGAL_MIN_AGE, LEGAL_VERSION };
export type { LegalDocId };

/** In-app order on Settings › Legal & policies */
export const LEGAL_INDEX: { id: LegalDocId; subtitle: string }[] = [
  { id: 'privacy', get subtitle() { return t('misc.legalPrivacySub'); } },
  { id: 'terms', get subtitle() { return t('misc.legalTermsSub'); } },
  { id: 'guidelines', get subtitle() { return t('misc.legalGuidelinesSub'); } },
  { id: 'grievance', get subtitle() { return t('misc.legalGrievanceSub'); } },
  { id: 'deletion', get subtitle() { return t('misc.legalDeletionSub'); } },
];

/* ------------------------------- reports -------------------------------- */
export type ReportReason = 'spam' | 'harassment' | 'hate' | 'violence' | 'sexual' | 'child_safety' | 'impersonation' | 'scam' | 'illegal' | 'other';
export const REPORT_REASONS: { value: ReportReason; label: string; sub: string }[] = [
  { value: 'spam', label: 'Spam', sub: 'Bulk, unwanted or promotional messages' },
  { value: 'scam', label: 'Scam or fraud', sub: 'Fake offers, asking for money, OTPs or passwords' },
  { value: 'harassment', label: 'Harassment or bullying', sub: 'Threatening, stalking or abusive messages' },
  { value: 'hate', label: 'Hate speech', sub: 'Attacks on religion, caste, gender, race or identity' },
  { value: 'violence', label: 'Violence or threats', sub: 'Threats, terrorism or incitement' },
  { value: 'sexual', label: 'Sexual content', sub: 'Unwanted or non-consensual intimate content' },
  { value: 'child_safety', label: 'Child safety', sub: 'Anything that sexualises or endangers a minor' },
  { value: 'impersonation', label: 'Impersonation', sub: 'Pretending to be someone else' },
  { value: 'illegal', label: 'Illegal activity', sub: 'Drugs, weapons, gambling or other crimes' },
  { value: 'other', label: 'Something else', sub: 'Tell us in your own words' },
];

/** REPORT_REASONS in the app language: [label, sub] */
export const REASON_KEYS: Record<ReportReason, [TKey, TKey]> = {
  spam: ['chat.reasonSpam', 'chat.reasonSpamSub'], scam: ['chat.reasonScam', 'chat.reasonScamSub'],
  harassment: ['chat.reasonHarassment', 'chat.reasonHarassmentSub'], hate: ['chat.reasonHate', 'chat.reasonHateSub'],
  violence: ['chat.reasonViolence', 'chat.reasonViolenceSub'], sexual: ['chat.reasonSexual', 'chat.reasonSexualSub'],
  child_safety: ['chat.reasonChild', 'chat.reasonChildSub'], impersonation: ['chat.reasonImpersonation', 'chat.reasonImpersonationSub'],
  illegal: ['chat.reasonIllegal', 'chat.reasonIllegalSub'], other: ['chat.reasonOther', 'chat.reasonOtherSub'],
};
export const REPORT_STATUS_KEYS: Record<MyReport['status'], TKey> = {
  open: 'notify.reportOpen', reviewing: 'notify.reportReviewing', actioned: 'notify.reportActioned', dismissed: 'notify.reportDismissed',
};

/** Most messages a reporter can attach (the server's limit). */
export const MAX_REPORT_EVIDENCE = 10;

export interface ReportEvidence { messageId: string; senderId: string | null; sentAt: string; kind: string; text?: string; fileName?: string }

/** The messages the reporter chose to share, as their phone shows them. 'me' becomes the reporter's real id;
 *  deleted messages and system rows are skipped; text is clipped to the server's limit. */
export function evidenceFrom(messages: Message[], myId: string | undefined, max = MAX_REPORT_EVIDENCE): ReportEvidence[] {
  return messages
    .filter((m) => !m.deleted && m.kind !== 'system')
    .slice(-max)
    .map((m) => {
      const card = m.kind === 'contact' && m.contact ? contactText(m.contact) : m.kind === 'location' && m.location ? locationText(m.location) : undefined;
      const text = (card ?? m.text ?? m.caption ?? '').slice(0, 4096);
      const fileName = (m.media as { fileName?: string } | undefined)?.fileName;
      return {
        messageId: String(m.id).slice(0, 80),
        senderId: m.senderId === 'me' ? (myId ?? null) : UUID.test(m.senderId) ? m.senderId : null,
        sentAt: new Date(m.createdAt).toISOString(),
        kind: KIND_MAP[m.kind] ?? 'text',
        ...(text ? { text } : {}),
        ...(fileName ? { fileName: fileName.slice(0, 120) } : {}),
      };
    });
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** app message kinds → the server's evidence kinds (a view-once photo is reported as a photo, unopened) */
const KIND_MAP: Partial<Record<Message['kind'], string>> = { text: 'text', image: 'image', viewOnce: 'image', video: 'video', voice: 'audio', document: 'document', poll: 'poll', call: 'call' };
export const isServerId = (id: string | undefined): id is string => !!id && UUID.test(id);

export interface ReportInput {
  targetType: 'user' | 'message' | 'group';
  targetUserId?: string;
  chatId?: string;
  messageId?: string;
  reason: ReportReason;
  details?: string;
  evidence?: ReportEvidence[];
  block?: boolean;
  exitGroup?: boolean;
}
export interface ReportReceipt { id: string; reference: string; status: string; createdAt: string; message: string }
export interface MyReport { id: string; reference: string; targetType: string; reason: ReportReason; status: 'open' | 'reviewing' | 'actioned' | 'dismissed'; createdAt: string; resolvedAt: string | null; resolutionNote: string | null }

export interface ConsentInfo { termsVersion: string | null; acceptedAt: string | null; ageConfirmed: boolean; currentVersion: string; needsConsent: boolean }

/** Compliance endpoints (Play policy, DPDP Act, IT Rules 2021). */
export function complianceApi(api: ApiClient) {
  return {
    recordConsent: () => api.request<ApiUser & { consent: ConsentInfo }>('/users/me/consent', { body: { termsVersion: LEGAL_VERSION, ageConfirmed: true } }),
    requestDeletionCode: () => api.request<{ ok: true; sent?: boolean; expiresInMinutes: number; resendAfterSeconds: number }>('/users/me/delete-code', { method: 'POST' }),
    deleteAccount: (proof: { password?: string; code?: string }) => api.request<{ deleted: true }>('/users/me', { method: 'DELETE', body: proof }),
    report: (input: ReportInput) => api.request<ReportReceipt>('/reports', { body: input }),
    myReports: async () => (await api.request<{ reports: MyReport[] }>('/reports/mine')).reports,
  };
}
