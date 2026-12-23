/** "Add participant" on a 1-to-1 call (pure — unit tested): who can be picked, and how many. The call becomes a
 *  mesh group call, so everyone together stays within the room limit. */
export interface AddPickRules {
  /** people already in the call (me and the other person) */
  inCall: readonly string[];
  blocked: readonly string[];
  /** the room limit, me included (MAX_CALL_PEOPLE) */
  roomMax: number;
  /** short name for messages */
  nameOf: (id: string) => string;
}

/** how many more people a call with `inCall` people can take */
export const addableCount = (r: Pick<AddPickRules, 'inCall' | 'roomMax'>) => Math.max(0, r.roomMax - r.inCall.length);

/** Tap on a person in the picker: the new selection, or why they can't be picked. */
export function toggleCallPick(picked: readonly string[], id: string, r: AddPickRules): { picked: string[] } | { error: string } {
  if (picked.includes(id)) return { picked: picked.filter((x) => x !== id) };
  if (r.inCall.includes(id)) return { error: `${r.nameOf(id)} is already in this call` };
  if (r.blocked.includes(id)) return { error: `Unblock ${r.nameOf(id)} to add them` };
  const max = addableCount(r);
  if (picked.length >= max) {
    return { error: max ? `You can add up to ${max} ${max === 1 ? 'person' : 'people'} · calls can have up to ${r.roomMax}` : `Calls can have up to ${r.roomMax} people` };
  }
  return { picked: [...picked, id] };
}
