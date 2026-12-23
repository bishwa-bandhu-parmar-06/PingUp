/** Polls: build a new one from what was typed, and work out a vote. Pure (no React, no network). */
import type { Poll } from '@/data/types';
import { sanitizeText } from './validation';

export const POLL_LIMITS = { question: 255, option: 100, minOptions: 2, maxOptions: 12 } as const;

export type PollDraftError = 'question' | 'options' | 'duplicate';

/** Clean up a typed poll: trims, drops empty option rows, caps the lengths. Errors: no question, fewer than 2
 *  options, or the same option twice (case-insensitive, like the server). */
export function buildPoll(question: string, options: string[], multi: boolean, newId: () => string): { poll: Poll } | { error: PollDraftError } {
  const q = sanitizeText(question, POLL_LIMITS.question);
  if (!q) return { error: 'question' };
  const texts = options.map((o) => sanitizeText(o, POLL_LIMITS.option)).filter(Boolean).slice(0, POLL_LIMITS.maxOptions);
  if (texts.length < POLL_LIMITS.minOptions) return { error: 'options' };
  if (new Set(texts.map((t) => t.toLowerCase())).size !== texts.length) return { error: 'duplicate' };
  return { poll: { question: q, multi: multi || undefined, options: texts.map((text) => ({ id: newId(), text, votes: 0, voters: [] })) } };
}

/** The options I've picked (my own votes are recorded as 'me'). */
export const myVotes = (poll: Poll): string[] =>
  poll.multi ? poll.options.filter((o) => o.voters.includes('me')).map((o) => o.id) : poll.myVote ? [poll.myVote] : [];

/** Tapping `optionId`: my picks afterwards. One answer: switch to it (or take it back). Several: toggle it. */
export function nextVote(poll: Poll, optionId: string): string[] {
  const mine = myVotes(poll);
  if (mine.includes(optionId)) return mine.filter((x) => x !== optionId);
  return poll.multi ? [...mine, optionId] : [optionId];
}

/** The poll after my tap, as this phone shows it at once. */
export function applyMyVote(poll: Poll, optionId: string): Poll {
  if (!poll.options.some((o) => o.id === optionId)) return poll;
  const picks = new Set(nextVote(poll, optionId));
  const options = poll.options.map((o) => {
    const had = o.voters.includes('me');
    const has = picks.has(o.id);
    if (had === has) return o;
    return { ...o, voters: has ? ['me', ...o.voters] : o.voters.filter((v) => v !== 'me'), votes: Math.max(0, o.votes + (has ? 1 : -1)) };
  });
  return { ...poll, options, myVote: poll.multi ? undefined : [...picks][0] };
}
