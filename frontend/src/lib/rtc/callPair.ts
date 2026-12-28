import type { createCallEngine } from './engine';

type Engine = ReturnType<typeof createCallEngine>;
export interface HoldSpec { callId: string; me?: boolean; peer?: boolean }

/** Call waiting: two 1-to-1 engines behind the one `callEngine` the app uses. The active call's engine answers
 *  every call; the held one keeps its connection, paused both ways, until it's resumed or ends. */
export function createCallPair(make: () => Engine) {
  const engines = [make(), make()] as const;
  let cur = 0;
  let heldId: string | null = null;
  const listeners = new Set<() => void>();
  const emit = () => { for (const l of listeners) l(); };
  for (const e of engines) e.subscribe(() => { if (e === engines[cur]) emit(); });
  const active = () => engines[cur];
  const find = (callId: string | null | undefined) => (callId ? engines.findIndex((e) => e.getState().callId === callId) : -1);
  const select = (i: number) => { if (i !== cur) { cur = i; emit(); } };

  const pair = {
    get available() { return active().available; },
    getState: () => active().getState(),
    subscribe(l: () => void) { listeners.add(l); return () => void listeners.delete(l); },
    attach(port: Parameters<Engine['attach']>[0]) { for (const e of engines) e.attach(port); },

    /** the app's calls changed: which engine is active, and who has each call on hold. Engines whose call is gone stop. */
    sync(spec: { active?: HoldSpec | null; held?: HoldSpec | null }) {
      heldId = spec.held?.callId ?? null;
      const hi = find(heldId);
      if (hi >= 0) { engines[hi].setHold('me', !!spec.held!.me); engines[hi].setHold('peer', !!spec.held!.peer); }
      const ai = find(spec.active?.callId);
      if (ai >= 0) {
        engines[ai].setHold('me', !!spec.active!.me);
        engines[ai].setHold('peer', !!spec.active!.peer);
        select(ai);
      } else if (hi >= 0 && hi === cur) select(1 - cur); // the new call starts on the free engine
      const keep = new Set([spec.active?.callId, heldId].filter(Boolean));
      for (const e of engines) {
        const s = e.getState();
        if (s.callId && !keep.has(s.callId) && !s.handover) e.stop();
      }
    },

    start(opts: Parameters<Engine['start']>[0]) {
      const i = find(opts.callId);
      if (i >= 0 && i !== cur) {
        if (active().getState().callId !== heldId) active().stop();
        select(i);
      } else if (i < 0 && active().getState().callId && active().getState().callId === heldId) select(1 - cur);
      return active().start(opts);
    },
    /** my camera while my video call rings: only when no call is on this engine (else none is shown) */
    preview(callId: string) { return active().preview(callId); },
    endPreview() { for (const e of engines) e.endPreview(); },
    /** the active call is over (a held one keeps running) */
    stop() {
      const id = active().getState().callId;
      if (id && id === heldId) return;
      active().stop();
    },
    /** everything stops (crash screen, sign-out) */
    stopAll() {
      heldId = null;
      for (const e of engines) e.stop();
    },
    /** caption messages from the active call only */
    onData(cb: (msg: unknown) => void) {
      const offs = engines.map((e) => e.onData((m) => { if (e === active()) cb(m); }));
      return () => { for (const off of offs) off(); };
    },

    open: (...a: Parameters<Engine['open']>) => active().open(...a),
    upgradeToVideo: () => active().upgradeToVideo(),
    setMuted: (m: boolean) => active().setMuted(m),
    setCamera: (on: boolean) => active().setCamera(on),
    setHold: (who: 'me' | 'peer', on: boolean) => active().setHold(who, on),
    sendData: (msg: unknown) => active().sendData(msg),
    switchCamera: () => active().switchCamera(),
    setSpeaker: (speaker: boolean, picked?: boolean) => active().setSpeaker(speaker, picked),
    /** fresh controls for a new call only: a call coming back from hold keeps its own (muted stays muted) */
    resetControls: (media: 'voice' | 'video', callId?: string) => { if (find(callId) < 0) active().resetControls(media); },
    setLowData: (on: boolean) => active().setLowData(on),
    /** Android has one screen capture: a share left running in the call on hold ends first */
    async startScreenShare(opts?: { audio?: boolean }) {
      const e = active();
      await Promise.all(engines.map((x) => (x === e ? undefined : x.stopScreenShare())));
      return e.startScreenShare(opts);
    },
    /** a group call starts sharing: no 1-to-1 call shares any more */
    async stopAllShares() { await Promise.all(engines.map((e) => e.stopScreenShare())); },
    stopScreenShare: () => active().stopScreenShare(),
    freeCamera: () => active().freeCamera(),
    beginHandover: () => active().beginHandover(),
    /** the active call's camera is really sending (Add participant carries only that into the room) */
    cameraLive: () => active().cameraLive(),
    /** the moved call's engine stops (never the call on hold, nor a new active call) */
    stopHandover() { for (const e of engines) if (e.getState().handover) e.stop(); },
    /** tests / diagnostics: the call ids each engine holds */
    calls: () => engines.map((e) => e.getState().callId),
  };
  return pair;
}
