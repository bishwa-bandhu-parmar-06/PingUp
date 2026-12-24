/** What live.ts tells the status archive / scheduled list, without importing their native modules (keeps live.ts
 *  testable in Node). lib/statusWire.ts fills these in on the phone. */

/** What a post brings to the archive (live.ts's StatusPost fits this shape). */
export interface ArchiveSource {
  clientId: string;
  kind: 'text' | 'image' | 'video' | 'voice';
  text?: string;
  caption?: string;
  background?: string;
  font?: string;
  style?: { gradient?: [string, string]; align?: 'center' | 'left' | 'right' };
  durationSec?: number;
  uri?: string;
  mimeType?: string;
  overlayUri?: string;
  music?: { uri: string; mimeType: string; title: string; artist?: string; startSec: number; durationSec: number };
}

export interface StatusHooks {
  /** posted now, or scheduled for `at` (`scheduled` = the server's scheduled row) */
  posted(src: ArchiveSource, at: number, scheduled?: unknown): void;
  /** a scheduled one went up / was dropped by the server */
  published(scheduledId: string): void;
  failed(scheduledId: string): void;
  refreshScheduled(): void;
  /** clientIds of my posts whose mention messages are still owed (handed out once) */
  owedMentions(clientIds: (string | undefined)[]): Promise<string[]>;
  /** signed out */
  reset(): void;
}

let hooks: Partial<StatusHooks> = {};
export const statusHooks = {
  set(h: Partial<StatusHooks>) { hooks = { ...hooks, ...h }; },
  get: (): Partial<StatusHooks> => hooks,
};
