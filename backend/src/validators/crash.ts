import { z } from 'zod';

/** Opt-in crash reports: only names, code locations and versions. Free text (messages) isn't accepted at all. */
const safe = (max: number) => z.string().trim().min(1).max(max).regex(/^[\w .,:;()<>$@#/+=\-[\]]+$/, 'Unexpected characters');
export const CRASH_KINDS = ['js_fatal', 'js_error', 'native_crash', 'native', 'anr'] as const;
export const crashReportSchema = z.object({
  kind: z.enum(CRASH_KINDS),
  errorName: safe(200),
  frames: z.array(safe(300)).max(30),
  appVersion: safe(40),
  osVersion: safe(40),
  deviceModel: safe(80),
  /** when it happened on the phone (ms); clamped to the last 30 days */
  at: z.number().int().positive(),
});
export const crashReportsSchema = z.object({ reports: z.array(crashReportSchema).min(1).max(5) });
export type CrashReportInput = z.infer<typeof crashReportSchema>;
