/** A chat notification's saved lines when a message is edited or deleted: the same rules as
 *  Notifier.updateChatLines (modules/pingup-notify), unit-tested here. */

export interface NoticeLine { m?: string; s?: string; t: string; p?: boolean; me?: boolean; r?: string }
export interface StoredChat { count: number; lines: NoticeLine[] }

/** text = the edited preview, null = deleted for everyone / disappeared. `cancel`: no message line is left. */
export function updateLines(stored: StoredChat, ids: readonly string[], text: string | null, locked: boolean): { stored: StoredChat; action: 'none' | 'post' | 'cancel'; removed: number } {
  const hit = (l: NoticeLine) => !l.me && !!l.m && ids.includes(l.m);
  let removed = 0;
  let edited = false;
  const lines: NoticeLine[] = [];
  for (const l of stored.lines) {
    if (!hit(l)) lines.push(l);
    else if (text === null) removed++;
    // a locked chat never keeps text
    else if (locked) lines.push(l);
    else {
      lines.push({ ...l, t: text.slice(0, 300), p: true });
      edited = true;
    }
  }
  if (!removed && !edited) return { stored, action: 'none', removed: 0 };
  const count = stored.count - removed;
  if (count <= 0 || !lines.some((l) => !l.me)) return { stored: { count: 0, lines: [] }, action: 'cancel', removed };
  return { stored: { count, lines }, action: 'post', removed };
}
