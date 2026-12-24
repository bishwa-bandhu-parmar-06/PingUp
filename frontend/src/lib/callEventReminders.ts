import { reminderPlan, type CallEvent } from './callLinks';

export type DueReminder = ReturnType<typeof reminderPlan>[number];

interface Deps {
  load: () => Promise<CallEvent[]>;
  /** the phone's own alarms: they fire with PingUp closed */
  schedule: (events: CallEvent[]) => Promise<void>;
  cancel: () => Promise<void>;
  isActive: () => boolean;
  banner: (due: DueReminder) => void;
  now: () => number;
}

/** Scheduled-call reminders: a banner while PingUp is open, the phone's alarms otherwise. */
export function createCallReminders(deps: Deps) {
  let latest: CallEvent[] | null = null;
  let timers: ReturnType<typeof setTimeout>[] = [];
  /** the newest request wins; none counts after stop() */
  let run = 0;
  const disarm = () => { for (const t of timers) clearTimeout(t); timers = []; };

  /** Until the events are known, alarms saved earlier stay as they are. */
  const arm = () => {
    disarm();
    if (!latest) return;
    if (!deps.isActive()) { void deps.schedule(latest); return; }
    void deps.cancel();
    timers = reminderPlan(latest, deps.now()).map((p) => setTimeout(() => deps.banner(p), p.inMs));
  };

  const plan = async () => {
    const mine = ++run;
    const events = await deps.load().catch(() => null);
    if (mine !== run || !events) return;
    latest = events;
    arm();
  };

  return {
    plan,
    /** An event changed. One that is off is forgotten now, even if the new list can't be loaded. */
    changed(eventId?: string, kind?: string) {
      if (latest && eventId && (kind === 'cancelled' || kind === 'removed')) {
        latest = latest.filter((e) => e.id !== eventId);
        arm();
      }
      return plan();
    },
    /** the app came to the front or left it */
    appStateChanged: arm,
    stop() { run += 1; disarm(); },
  };
}

/* I changed an event myself (scheduled, edited, cancelled, answered) */
const listeners = new Set<(eventId?: string, kind?: string) => void>();
export const onMyCallEventChange = (fn: (eventId?: string, kind?: string) => void) => { listeners.add(fn); return () => void listeners.delete(fn); };
export const callEventChangedByMe = (eventId?: string, kind?: string) => { for (const fn of listeners) fn(eventId, kind); };
