/** Android Telecom ↔ PingUp call state (CallTelecom.kt). Pure: what Telecom should know about the PingUp call,
 *  and which existing PingUp action a Telecom request maps to. */

export type TelecomState = 'ringing' | 'dialing' | 'active' | 'held';

/** sent to native as JSON (telecomUpdate); key: the PingUp call session (kept across call waiting swaps) */
export interface TelecomTarget {
  key: string;
  name: string;
  video: boolean;
  incoming: boolean;
  state: TelecomState;
}

export interface TelecomInput {
  /** ringing for me (1-to-1) */
  incoming: { callId: string; name: string; video: boolean } | null;
  /** my 1-to-1 call on screen */
  active: { callId: string; name: string; video: boolean; connected: boolean; heldByMe: boolean } | null;
  /** call waiting: my other 1-to-1 call, on hold */
  held: { callId: string } | null;
  /** my group call room */
  room: { roomId: string; name: string; video: boolean; waiting: boolean; heldByMe: boolean } | null;
}

export function telecomTarget(i: TelecomInput, prev: TelecomTarget | null): TelecomTarget | null {
  const inCall = !!(i.active || i.room || i.held);
  const ids = [i.active?.callId, i.room?.roomId, i.held?.callId, inCall ? undefined : i.incoming?.callId].filter((x): x is string => !!x);
  if (!ids.length) return null;
  const same = !!prev && ids.includes(prev.key);
  const key = same ? prev!.key : ids[0];
  const incoming = same ? prev!.incoming : !inCall && key === i.incoming?.callId;
  const name = same ? prev!.name : i.active?.name ?? i.room?.name ?? i.incoming?.name ?? 'PingUp';
  const video = i.active ? i.active.video : i.room ? i.room.video : i.incoming?.video ?? prev?.video ?? false;
  // once active, a session stays active / held (a new call placed during call waiting isn't "dialing" again)
  const wasUp = same && (prev!.state === 'active' || prev!.state === 'held');
  let state: TelecomState;
  if (!inCall) state = 'ringing';
  else if ((i.active ? i.active.heldByMe : true) && (i.room ? i.room.heldByMe : true)) state = 'held';
  else if (!wasUp && i.active && !i.active.connected && !i.room) state = 'dialing';
  else if (!wasUp && !i.active && i.room?.waiting) state = 'dialing';
  else state = 'active';
  return { key, name, video, incoming, state };
}

/** what native gets: the target, or "none" for the session that ended (null: nothing to send) */
export function telecomMessage(prev: TelecomTarget | null, next: TelecomTarget | null): string | null {
  if (next) return JSON.stringify(next) === JSON.stringify(prev) ? null : JSON.stringify(next);
  return prev ? JSON.stringify({ key: prev.key, state: 'none' }) : null;
}

/** Telecom asks: hold (another app's call was answered), resume, end (headset / car / watch), answer. */
export type TelecomEvent = 'hold' | 'resume' | 'end' | 'answer';
export type AppAction = 'hold' | 'resume' | 'holdGroup' | 'resumeGroup' | 'hangup' | 'leaveGroup' | 'decline' | 'answer';

export interface AppSnapshot {
  incoming: { callId: string } | null;
  active: { callId: string; connected: boolean; heldByMe: boolean } | null;
  room: { roomId: string; heldByMe: boolean } | null;
}

/** The existing PingUp action for a Telecom request, or null (already so: requests are idempotent). */
export function telecomAction(e: TelecomEvent, s: AppSnapshot, key: string): AppAction | null {
  const mine = s.active?.callId === key || s.room?.roomId === key || s.incoming?.callId === key || !!(s.active || s.room);
  if (!mine) return null;
  switch (e) {
    case 'hold':
      // still ringing out: cancel it, so a later answer can't take the line from the other call
      if (s.active) return !s.active.connected ? 'hangup' : !s.active.heldByMe ? 'hold' : null;
      return s.room && !s.room.heldByMe ? 'holdGroup' : null;
    case 'resume':
      if (s.active) return s.active.heldByMe ? 'resume' : null;
      return s.room?.heldByMe ? 'resumeGroup' : null;
    case 'end':
      if (s.active) return 'hangup';
      if (s.room) return 'leaveGroup';
      return s.incoming?.callId === key ? 'decline' : null;
    case 'answer':
      return !s.active && !s.room && s.incoming?.callId === key ? 'answer' : null;
  }
}

/** One run of each action at a time: a repeated Telecom request while it runs does nothing. */
export function createInflight() {
  const busy = new Set<AppAction>();
  return {
    async run(a: AppAction, fn: () => Promise<unknown>): Promise<boolean> {
      if (busy.has(a)) return false;
      busy.add(a);
      try {
        await fn();
        return true;
      } finally {
        busy.delete(a);
      }
    },
    busy: (a: AppAction) => busy.has(a),
  };
}
