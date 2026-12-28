/** Small decisions the screens share. Pure (no React Native), so they are unit-tested. */
import { contactLabel, locationLabel } from '@/lib/shareCards';
import type { Message, QuotedMessage } from '@/data/types';
import { t } from '@/i18n/core';
import { plainPreview } from '@/lib/textFormat';

/* ---------------- quotes ---------------- */
type Quotable = Pick<Message, 'kind' | 'text' | 'caption' | 'media' | 'poll' | 'contact'>;
/** What a message is called when it has no words of its own ("Video", "report.pdf"…). */
export function kindLabel(m: Pick<Message, 'kind' | 'media' | 'poll' | 'contact'>): string {
  switch (m.kind) {
    case 'voice': return t('common.voiceMessage');
    case 'poll': return m.poll?.question || t('common.poll');
    case 'contact': return `👤 ${contactLabel(m.contact)}`;
    case 'location': return `📍 ${locationLabel()}`;
    case 'video': return t('common.video');
    case 'document': return m.media?.fileName || t('common.document');
    case 'image':
    case 'viewOnce': return t('common.photo');
    default: return t('common.message');
  }
}
/** no formatting marks, and spoilers stay hidden */
export const quoteText = (m: Quotable): string => plainPreview(m.text || m.caption || '') || kindLabel(m);
export const quoteOf = (m: Message): QuotedMessage => ({ id: m.id, senderId: m.senderId, text: quoteText(m), kind: m.kind });

/* ---------------- chat screen ---------------- */
/** Read receipts go out only while someone can really see the messages. */
export const canMarkRead = (s: { focused: boolean; active: boolean; chatLocked: boolean; appLocked: boolean }) =>
  s.focused && s.active && !s.chatLocked && !s.appLocked;

/** My messages still waiting to go out (one that failed needs a tap, it isn't queued). */
export const queuedCount = (messages: readonly Pick<Message, 'senderId' | 'status' | 'failed'>[]) =>
  messages.filter((m) => m.senderId === 'me' && m.status === 'pending' && !m.failed).length;

type Hit = Pick<Message, 'id' | 'createdAt'>;
/** Search hits, each once, oldest first: the loaded chat's (`local`) and the ones found on disk. */
export function mergeHits(local: readonly Hit[], found: readonly Hit[]): string[] {
  const byId = new Map([...found, ...local].map((m) => [m.id, m.createdAt]));
  return [...byId].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/** Loaded + stored messages, each once, oldest first. The loaded copy wins (it's the newer one). */
export function mergeMessages(loaded: readonly Message[], stored: readonly Message[]): Message[] {
  const byId = new Map(stored.map((m) => [m.id, m]));
  for (const m of loaded) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
}

/* ---------------- groups ---------------- */
/** A group I left: the server no longer says who is in it. */
export const membersHidden = (c: { left?: boolean; memberIds: readonly string[] }) => !!c.left && !c.memberIds.some((m) => m !== 'me');
export const groupSizeText = (c: { left?: boolean; memberIds: readonly string[] }) =>
  membersHidden(c) ? t('chat.groupNoLongerMember') : t('chat.groupMembers', { count: c.memberIds.length });

/* ---------------- signing in ---------------- */
/** After Google or an emailed code proved an address that had never been confirmed. */
export const passwordRemovedMessage = () => t('auth.passwordRemoved', { path: [t('common.settings'), t('tabs.sAccount'), t('tabs.sSignIn')].join(' › ') });

/* ---------------- hold to record ---------------- */
/** how far (px) to slide the held mic left to cancel / up to lock */
export const MIC_CANCEL_PX = 90;
export const MIC_LOCK_PX = 80;
/** released at (dx, dy) from where the mic was pressed → what happens to the held recording */
export const micHoldAction = (dx: number, dy: number): 'send' | 'cancel' | 'lock' =>
  dx <= -MIC_CANCEL_PX ? 'cancel' : dy <= -MIC_LOCK_PX ? 'lock' : 'send';

/** What the round composer button does now. A running recording wins over typed text, which stays in the box. */
export const composerButton = (recording: boolean, hasText: boolean): 'sendVoice' | 'sendText' | 'record' =>
  recording ? 'sendVoice' : hasText ? 'sendText' : 'record';

/** let go of the voice status mic sooner than this = a tap: it keeps recording hands-free */
export const VOICE_TAP_MS = 300;
/** Finger lifted from the voice status button. A tap starts hands-free recording and the next one posts it;
 *  after a hold the recording is kept, to listen to before posting. */
export const voiceStatusRelease = (handsFree: boolean, heldMs: number): 'send' | 'handsFree' | 'keep' =>
  handsFree ? 'send' : heldMs < VOICE_TAP_MS ? 'handsFree' : 'keep';

/* ---------------- photo / video editor ---------------- */
type Marks = { strokes: readonly unknown[]; overlays: readonly { type: string; card?: string }[] };
/** Drawings, blur, stickers and text can cover something private: without them the photo or video must not go out.
 *  Only the music label may be left off. */
export const mustKeepMarks = (e?: Marks) =>
  !!e && (e.strokes.length > 0 || e.overlays.some((o) => !(o.type === 'card' && o.card === 'music')));

/** Waits until every picture in `ids` has loaded: true once all have, false after `ms`. */
export function waitForPictures(ids: readonly string[], ms: number) {
  const left = new Set(ids);
  let done: (ok: boolean) => void = () => {};
  const ready = new Promise<boolean>((r) => { done = r; });
  const timer = setTimeout(() => done(false), ms);
  const check = () => {
    if (left.size) return;
    clearTimeout(timer);
    done(true);
  };
  check();
  return { ready, loaded: (id: string) => { left.delete(id); check(); } };
}

/** Toast after a post that stopped half-way: the ones left stay in the editor. */
export const partPostedText = (posted: number, left: number) => t('chat.partPosted', { posted, left });

/* ---------------- status ---------------- */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Text status: long text gets smaller so it stays between the header and the reply bar. */
export function statusTextStyle(text: string): { fontSize: number; lineHeight: number } {
  const n = text.length + (text.split('\n').length - 1) * 25;
  const fontSize = n <= 80 ? 30 : n <= 200 ? 24 : n <= 400 ? 19 : 16;
  return { fontSize, lineHeight: Math.round(fontSize * 1.28) };
}

/** Everything this person has up right now was seen (each item is ticked off on its own). */
export function statusSeen(s: { id: string; viewed?: boolean; items?: readonly { id: string; viewed?: boolean }[] }, viewed: Readonly<Record<string, unknown>>): boolean {
  if (!s.items?.length) return !!s.viewed || !!viewed[s.id];
  return s.items.every((i) => !!i.viewed || !!viewed[i.id]);
}

/** typing right after a send: the box may still hold the sent text in front of the new; null once it doesn't */
export function stripResent(incoming: string, sent: string): string | null {
  return sent && incoming.startsWith(sent) ? incoming.slice(sent.length) : null;
}
